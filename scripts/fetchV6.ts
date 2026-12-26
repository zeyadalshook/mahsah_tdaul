import { V6_REPLAY_SYMBOLS } from '../shared/paperAccount';
import { fetchBasket } from './fetchBasket';

await fetchBasket('data/v6-markets.json', V6_REPLAY_SYMBOLS);
