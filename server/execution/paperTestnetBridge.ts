import { PAPER_STOP, type PaperEvent, type V10LiveEngine, type V11LiveEngine, type V12LiveEngine } from '../../shared/paperAccount';
import type { TestnetDriftRecord, TestnetService, TestnetStoredOrder } from './testnetService';

export type BridgeSourceEngine = 'paper' | V10LiveEngine | V11LiveEngine | V12LiveEngine;
const VALID_BRIDGE_ENGINES = new Set<BridgeSourceEngine>(['paper', 'v9', 'v10Cons', 'v10Bal', 'v11Cons', 'v11Bal', 'v12Cons', 'v12Bal']);

export interface PaperBridgeOptions {
  env?: NodeJS.ProcessEnv;
  engineId?: BridgeSourceEngine;
  maxSlippageAlertBps?: number;
  reconcileAfterFill?: boolean;
  syncMissingFilters?: boolean;
}

export interface BridgeResult {
  forwarded: boolean;
  reason?: string;
  order?: TestnetStoredOrder;
  drift?: TestnetDriftRecord;
  reconciled?: boolean;
}

export function resolveBridgeEngine(raw?: string): BridgeSourceEngine {
  const clean = (raw ?? '').trim() as BridgeSourceEngine;
  return VALID_BRIDGE_ENGINES.has(clean) ? clean : 'paper';
}

export function buildBridgeClientOrderId(
  event: Pick<PaperEvent, 'symbol' | 'action' | 'at'>,
  engineId: BridgeSourceEngine = 'paper',
): string {
  const sym = String(event.symbol ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const side = event.action === 'BUY' ? 'B' : 'S';
  const prefix = engineId === 'paper' ? 'p2t' : `p2t_${engineId}`;
  return `${prefix}_${sym}_${side}_${Math.floor(event.at)}`.slice(0, 36);
}

// Bridges settled PaperEngine BUY/SELL signals to Binance Spot Testnet ONLY.
// Never throws back into PaperEngine so protective paper exits can never be blocked.
export class PaperToTestnetBridge {
  private readonly env: NodeJS.ProcessEnv;
  private readonly engineId: BridgeSourceEngine;
  private readonly maxSlippageAlertBps: number;
  private readonly reconcileAfterFill: boolean;
  private readonly syncMissingFilters: boolean;

  constructor(private readonly service: TestnetService, options: PaperBridgeOptions = {}) {
    this.env = options.env ?? process.env;
    this.engineId = options.engineId ?? resolveBridgeEngine(this.env.TESTNET_BRIDGE_ENGINE);
    this.maxSlippageAlertBps = options.maxSlippageAlertBps ?? (Number(this.env.TESTNET_MAX_SLIPPAGE_ALERT_BPS) || 100);
    this.reconcileAfterFill = options.reconcileAfterFill ?? false;
    this.syncMissingFilters = options.syncMissingFilters ?? true;
  }

  public getTargetEngine(): BridgeSourceEngine {
    return this.engineId;
  }

  public shouldHandle(sourceEngine: BridgeSourceEngine): boolean {
    return this.isActive() && sourceEngine === this.engineId;
  }

  public isActive(): boolean {
    const bridgeFlag = this.env.TESTNET_AUTO_BRIDGE === 'true';
    const dryRunLocked = (this.env.DRY_RUN ?? 'true') !== 'false';
    return bridgeFlag && dryRunLocked && this.service.isEnabled();
  }

  public async handlePaperEvent(event: PaperEvent, sourceEngine: BridgeSourceEngine = this.engineId): Promise<BridgeResult> {
    if (event.action !== 'BUY' && event.action !== 'SELL') {
      return { forwarded: false, reason: 'IGNORED_EVENT_TYPE' };
    }
    if (!this.isActive()) {
      return { forwarded: false, reason: 'BRIDGE_DISABLED' };
    }
    if (sourceEngine !== this.engineId) {
      return { forwarded: false, reason: `ENGINE_MISMATCH:${sourceEngine}!=${this.engineId}` };
    }
    if (!event.symbol || !event.quantity || event.quantity <= 0 || !event.price || event.price <= 0) {
      return { forwarded: false, reason: 'INVALID_PAPER_FILL' };
    }

    const clientOrderId = buildBridgeClientOrderId(event, this.engineId);
    try {
      if (this.syncMissingFilters && !this.service.getSymbolFilters(event.symbol)) {
        try {
          await this.service.syncExchangeFilters([event.symbol]);
        } catch {
          // Proceed even if exchangeInfo fetch temporarily fails; Testnet API still validates.
        }
      }

      const stopLossPrice =
        event.action === 'BUY'
          ? event.stopPrice ?? Number((event.price * (1 - PAPER_STOP)).toFixed(8))
          : undefined;

      const order = await this.service.placeOrder(
        {
          symbol: event.symbol,
          side: event.action,
          type: 'MARKET',
          quantity: event.quantity,
          stopLossPrice,
          clientOrderId,
        },
        event.price,
      );

      let drift: TestnetDriftRecord | undefined;
      let reconciled = false;
      if (order.executedQuantity > 0 && order.executedPrice > 0) {
        drift = this.service.recordDrift({
          clientOrderId,
          symbol: event.symbol,
          side: event.action,
          paperPrice: event.price,
          testnetPrice: order.executedPrice,
          quantity: order.executedQuantity,
          engineId: this.engineId,
        });
        if (this.reconcileAfterFill || Math.abs(drift.slippageBps) > this.maxSlippageAlertBps) {
          await this.service.reconcilePositions();
          reconciled = true;
        }
      }

      return { forwarded: true, order, drift, reconciled };
    } catch (err: any) {
      const reason = String(err?.message ?? err ?? 'BRIDGE_ERROR');
      console.error(`[PaperToTestnetBridge] failed for ${event.symbol} ${event.action} (${clientOrderId}): ${reason}`);
      return { forwarded: false, reason };
    }
  }
}
