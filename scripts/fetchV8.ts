import { V8_REPLAY_SYMBOLS } from '../shared/paperAccount';
import { fetchBasket } from './fetchBasket';

await fetchBasket('data/v8-markets.json', V8_REPLAY_SYMBOLS);
