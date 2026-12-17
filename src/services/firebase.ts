import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const ADMIN_BOOTSTRAP_EMAIL = 'essanzaa@gmail.com';

const existingApps = getApps();
export const firebaseApp: FirebaseApp =
  existingApps.length > 0 ? existingApps[0] : initializeApp(firebaseConfig);

export const firebaseAuth: Auth = getAuth(firebaseApp);

const firestoreDatabaseId = (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId;

function createFirestoreInstance(app: FirebaseApp): Firestore {
  try {
    return firestoreDatabaseId
      ? initializeFirestore(
          app,
          {
            localCache: persistentLocalCache({
              tabManager: persistentMultipleTabManager(),
            }),
          },
          firestoreDatabaseId
        )
      : initializeFirestore(app, {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        });
  } catch {
    return firestoreDatabaseId ? getFirestore(app, firestoreDatabaseId) : getFirestore(app);
  }
}

export const db: Firestore = createFirestoreInstance(firebaseApp);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = firebaseAuth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid ?? null,
      email: currentUser?.email ?? null,
      emailVerified: currentUser?.emailVerified ?? null,
      isAnonymous: currentUser?.isAnonymous ?? null,
      tenantId: currentUser?.tenantId ?? null,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<{
  connected: boolean;
  offline: boolean;
  message: string;
}> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return {
      connected: true,
      offline: false,
      message: 'Connected to Firebase Firestore server.',
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return {
        connected: false,
        offline: true,
        message: 'Firestore client is offline.',
      };
    }
    // Missing/insufficient permissions on /test/connection when signed out still proves server reachability
    if (msg.includes('Missing or insufficient permissions') || msg.includes('permission-denied')) {
      return {
        connected: true,
        offline: false,
        message: 'Firestore server reachable (authentication required for protected documents).',
      };
    }
    return {
      connected: false,
      offline: false,
      message: msg,
    };
  }
}

// Run initial connection check on boot
void testFirestoreConnection();

const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('https://www.googleapis.com/auth/drive.file');
googleProvider.setCustomParameters({
  prompt: 'select_account',
  login_hint: ADMIN_BOOTSTRAP_EMAIL,
});

let inMemoryDriveAccessToken: string | null = null;
let inMemoryDriveTokenExpiresAt = 0;

export function getDriveAccessToken(): string | null {
  if (!inMemoryDriveAccessToken) return null;
  if (Date.now() >= inMemoryDriveTokenExpiresAt) {
    inMemoryDriveAccessToken = null;
    inMemoryDriveTokenExpiresAt = 0;
    return null;
  }
  return inMemoryDriveAccessToken;
}

export function clearDriveAccessToken(): void {
  inMemoryDriveAccessToken = null;
  inMemoryDriveTokenExpiresAt = 0;
}

export async function signInWithGoogleCloud(): Promise<{ user: User; driveAccessToken: string | null }> {
  const result = await signInWithPopup(firebaseAuth, googleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken || null;
  if (accessToken) {
    inMemoryDriveAccessToken = accessToken;
    inMemoryDriveTokenExpiresAt = Date.now() + 50 * 60 * 1000;
  }
  return { user: result.user, driveAccessToken: accessToken };
}

export async function connectGoogleDriveAccount(): Promise<{ user: User; driveAccessToken: string | null }> {
  const driveProvider = new GoogleAuthProvider();
  driveProvider.addScope('https://www.googleapis.com/auth/drive.file');
  driveProvider.setCustomParameters({
    prompt: 'consent select_account',
    login_hint: ADMIN_BOOTSTRAP_EMAIL,
  });
  const result = await signInWithPopup(firebaseAuth, driveProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken || null;
  if (accessToken) {
    inMemoryDriveAccessToken = accessToken;
    inMemoryDriveTokenExpiresAt = Date.now() + 50 * 60 * 1000;
  }
  return { user: result.user, driveAccessToken: accessToken };
}

export async function signOutGoogleCloud(): Promise<void> {
  clearDriveAccessToken();
  await signOut(firebaseAuth);
}

