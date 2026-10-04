/** Ensure test configuration remains deterministic without suppressing runtime errors. */
if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'test';
}
