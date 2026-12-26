import { V7_REPLAY_SYMBOLS } from '../shared/paperAccount';
import { fetchBasket } from './fetchBasket';

await fetchBasket('data/v7-markets.json', V7_REPLAY_SYMBOLS);
