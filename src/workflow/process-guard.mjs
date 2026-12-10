/**
 * The guard between a caller and a command, so everything the command starts
 * stops when the caller stops it or goes away. Its roles, its arguments and
 * the reasons are in `process-group.mjs`.
 */
import { runGuard } from './process-group.mjs';

runGuard(process.argv.slice(2));
