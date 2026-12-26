// Binance Spot Testnet Exchange Adapter
// Connects to Binance Spot Testnet (https://testnet.binance.vision)

import {
  ExchangeAdapter,
  OrderRequest,
  ExchangeBalance,
} from './ExchangeAdapter';
import { ExecutedOrder } from '../../risk/riskTypes';

export class TestnetAdapter implements ExchangeAdapter {


  public getName(): string {
    return 'Binance Spot Testnet (شبكة اختبار بينانس)';
  }

  public isTestnet(): boolean {
    return true;
  }

  public async getBalances(): Promise<ExchangeBalance[]> {
    const res = await fetch('/api/execution/testnet/balances');
    if (!res.ok) throw new Error('Testnet balance unavailable');
    const balances = await res.json();
    if (!Array.isArray(balances)) throw new Error('Invalid testnet balances');
    return balances;
  }

  public async createOrder(req: OrderRequest): Promise<ExecutedOrder> {
    const res = await fetch('/api/execution/testnet/order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    if (!res.ok) throw new Error('Order unconfirmed. Reconcile before retrying.');
    const order = await res.json();
    if (order?.clientOrderId !== req.clientOrderId || order.symbol !== req.symbol ||
        order.side !== req.side || !order.state ||
        (order.state === 'FILLED' && (order.executedQuantity !== req.quantity ||
          !Number.isFinite(order.executedPrice) || order.executedPrice <= 0))) {
      throw new Error('Invalid testnet confirmation');
    }
    return order;
  }

  public async cancelOrder(symbol: string, clientOrderId: string): Promise<boolean> {
    try {
      const res = await fetch(`/api/execution/testnet/order/${symbol}/${clientOrderId}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  public async getOrderStatus(symbol: string, clientOrderId: string): Promise<ExecutedOrder | null> {
    try {
      const res = await fetch(`/api/execution/testnet/order/${symbol}/${clientOrderId}`);
      if (res.ok) return await res.json();
    } catch {}
    return null;
  }

  public async cancelAllOrders(symbol?: string): Promise<number> {
    try {
      const res = await fetch('/api/execution/testnet/cancel-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol }),
      });
      if (res.ok) {
        const data = await res.json();
        return data.canceledCount || 0;
      }
    } catch {}
    throw new Error('Testnet cancellation unconfirmed');
  }

  public async reconcilePositions(): Promise<{ localMatchExchange: boolean; driftPct: number }> {
    const res = await fetch('/api/execution/testnet/reconcile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (!res.ok) throw new Error('Testnet reconciliation unavailable');
    const report = await res.json();
    return {
      localMatchExchange: !!report?.ok,
      driftPct: Number(report?.maxDriftPct ?? 0),
    };
  }
}
