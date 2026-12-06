import * as Keychain from 'react-native-keychain';
import type { SecureStore } from '../core/account-store.ts';

// Session token and device ID in the Android Keystore, one service per key.
const service = (key: string) => `dev.coupleroom.${key}`;

export const keychainStore: SecureStore = {
  async read(key) {
    const entry = await Keychain.getGenericPassword({ service: service(key) });
    return entry ? entry.password : null;
  },
  async write(key, value) {
    await Keychain.setGenericPassword('couple-room', value, { service: service(key) });
  },
  async remove(key) {
    await Keychain.resetGenericPassword({ service: service(key) });
  },
};
