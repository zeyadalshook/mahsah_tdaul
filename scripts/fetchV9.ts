import { V9_REPLAY_SYMBOLS } from '../shared/paperAccount';
import { fetchBasket } from './fetchBasket';

await fetchBasket('data/v9-markets.json', V9_REPLAY_SYMBOLS);
