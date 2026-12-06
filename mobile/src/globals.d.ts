// Hermes provides a monotonic clock; React Native's TypeScript config omits the DOM lib that declares it.
declare const performance: { now(): number };
