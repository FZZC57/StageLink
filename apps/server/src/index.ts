import { readConfig } from './config.js';
import { startServer } from './start.js';

await startServer(readConfig());
