import { Capacitor, registerPlugin } from '@capacitor/core';

export interface OysterunHardwareKeySupportResult {
  supported: boolean;
  platform: 'ios' | 'android' | 'web';
  backing: 'secure_enclave' | 'strongbox' | 'tee' | 'software_only_rejected' | 'unsupported';
  userAuthenticationRequired?: boolean;
  reason?: string | null;
}

export interface OysterunHostKeyStatusResult {
  exists: boolean;
  hardwareBacked: boolean;
  backing?: string;
  userAuthenticationRequired?: boolean;
  legacyKeyRemoved?: boolean;
  publicKeyPem?: string;
}

export interface OysterunEnsureHostKeyResult {
  hostId: string;
  publicKeyPem: string;
  hardwareBacked: boolean;
  backing: string;
  userAuthenticationRequired?: boolean;
  legacyKeyRemoved?: boolean;
  created: boolean;
}

export interface OysterunSignPayloadResult {
  hostId: string;
  signatureBase64Url: string;
  publicKeyPem: string;
  hardwareBacked: boolean;
  backing: string;
  userAuthenticationRequired?: boolean;
}

export interface OysterunDeviceKeyPluginInterface {
  isHardwareKeySupported(): Promise<OysterunHardwareKeySupportResult>;
  hasHostKey(options: { hostId: string }): Promise<OysterunHostKeyStatusResult>;
  ensureHostKey(options: { hostId: string; requireBiometric?: boolean }): Promise<OysterunEnsureHostKeyResult>;
  signPayload(options: {
    hostId: string;
    payloadBase64: string;
    promptTitle?: string;
    requireBiometric?: boolean;
  }): Promise<OysterunSignPayloadResult>;
  deleteHostKey(options: { hostId: string }): Promise<{ deleted: boolean; hostId: string }>;
}

export const OysterunDeviceKey = registerPlugin<OysterunDeviceKeyPluginInterface>('OysterunDeviceKey');

export function isOysterunNativeDeviceKeyAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('OysterunDeviceKey');
}
