// Release builds talk to the hosted Worker. Debug builds use the local Worker
// through `adb reverse tcp:8787 tcp:8787`, which also returns debug sign-in codes.
export const HOSTED_API_URL = 'https://couple-watch-room.sourav-das120699.workers.dev';
export const DEBUG_API_URL = 'http://localhost:8787';
export const API_URL = __DEV__ ? DEBUG_API_URL : HOSTED_API_URL;
