# Couple Room for Android

The React Native Android client. `src/core` is a platform-free TypeScript port of the Mac client's room logic (`apple/Sources/RoomModel.swift`, `RoomPlayback.swift`, `AccountModel.swift`) with the same timings and protocol. `src/native` adapts it to WebRTC, ExoPlayer, the Android Keystore and the room WebSocket. `src/ui` holds the screens.

```sh
npm ci
npx tsc --noEmit && npx jest
```

Debug builds, the signed release APK and the release secrets are described in the [project README](../README.md#build-and-run-the-android-app).
