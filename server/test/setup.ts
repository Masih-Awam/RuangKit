// Server component test setup. A stable test-only key lets SQLite fixtures
// exercise encrypted persistence and restart behavior.
process.env.RUANGKIT_SECRET_KEY ??= Buffer.alloc(32, 42).toString('base64');
