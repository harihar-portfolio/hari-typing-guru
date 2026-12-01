// Hari Typing Guru v4 — Firebase wrapper (the only file that touches the SDK).
// Firebase JS SDK 11.1.0 (modular), downloaded from https://www.gstatic.com/firebasejs/11.1.0/
// and bundled locally in ./lib so the app shell never depends on a CDN.
import { initializeApp } from './firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut as fbSignOut
} from './firebase-auth.js';
import {
  getFirestore, doc, setDoc, updateDoc, deleteDoc, getDocFromServer, collection, getDocsFromServer,
  query, where, serverTimestamp, arrayUnion, deleteField, Timestamp
} from './firebase-firestore.js';

export const firebaseConfig = {
  apiKey: 'AIzaSyDBhsUSrB6WSmijVQ4ZkLFUzUTkw4op0dU',
  authDomain: 'hari-typing-guru.firebaseapp.com',
  projectId: 'hari-typing-guru',
  storageBucket: 'hari-typing-guru.firebasestorage.app',
  messagingSenderId: '630321807179',
  appId: '1:630321807179:web:44e819c640bcbaf587b2ce'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const toMs = v => (v && typeof v.toMillis === 'function') ? v.toMillis() : (v == null ? null : Number(v));
function plain(snap) {
  if (!snap.exists()) return null;
  const d = snap.data();
  const out = { ...d };
  for (const k of ['trialStart', 'lastSeen', 'paidAt', 'createdAt', 'reviewedAt']) if (k in d) out[k] = toMs(d[k]);
  return out;
}

export const fb = {
  onUser(cb) {
    getRedirectResult(auth).catch(() => {});
    return onAuthStateChanged(auth, u => cb(u ? { uid: u.uid, email: u.email || '', name: u.displayName || '', emailVerified: !!u.emailVerified } : null));
  },
  async signIn() {
    const p = new GoogleAuthProvider();
    p.setCustomParameters({ prompt: 'select_account' });
    try { await signInWithPopup(auth, p); }
    catch (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) return signInWithRedirect(auth, p);
      throw e;
    }
  },
  signOut() { return fbSignOut(auth); },

  // ---- student side ----
  async getUser(uid) { return plain(await getDocFromServer(doc(db, 'users', uid))); },
  createUser(uid, { email, name, deviceId }) {
    return setDoc(doc(db, 'users', uid), { email, name, trialStart: serverTimestamp(), lastSeen: serverTimestamp(), paid: false, devices: [deviceId] });
  },
  touch(uid, addDeviceId) {
    const patch = { lastSeen: serverTimestamp() };
    if (addDeviceId) patch.devices = arrayUnion(addDeviceId);
    return updateDoc(doc(db, 'users', uid), patch);
  },
  async getPayment(uid) { return plain(await getDocFromServer(doc(db, 'payments', uid))); },
  createPayment(uid, { email, name, utr }) {
    return setDoc(doc(db, 'payments', uid), { uid, email, name, utr, amount: 99, status: 'pending', createdAt: serverTimestamp() });
  },

  // ---- admin side (Firestore rules allow these only for the admin emails) ----
  async listPayments(status) {
    const q = status ? query(collection(db, 'payments'), where('status', '==', status)) : collection(db, 'payments');
    return (await getDocsFromServer(q)).docs.map(s => ({ id: s.id, ...plain(s) }));
  },
  async listUsers() { return (await getDocsFromServer(collection(db, 'users'))).docs.map(s => ({ id: s.id, ...plain(s) })); },
  async activate(uid) {
    await updateDoc(doc(db, 'users', uid), { paid: true, paidAt: serverTimestamp() });
    try { await updateDoc(doc(db, 'payments', uid), { status: 'approved', reviewedAt: serverTimestamp() }); } catch (e) { /* no payment doc (manual activation) */ }
  },
  reject(uid) { return updateDoc(doc(db, 'payments', uid), { status: 'rejected', reviewedAt: serverTimestamp() }); },
  deletePayment(uid) { return deleteDoc(doc(db, 'payments', uid)); },
  resetDevices(uid) { return updateDoc(doc(db, 'users', uid), { devices: [] }); },
  // ---- admin testing tools ----
  expireTrial(uid) { return updateDoc(doc(db, 'users', uid), { trialStart: Timestamp.fromMillis(Date.now() - 8 * 86400000) }); },
  resetTrial(uid) { return updateDoc(doc(db, 'users', uid), { trialStart: serverTimestamp() }); },
  deactivate(uid) { return updateDoc(doc(db, 'users', uid), { paid: false, paidAt: deleteField() }); },
  testPayment(u) {
    return setDoc(doc(db, 'payments', u.id), { uid: u.id, email: u.email || '', name: u.name || '', utr: '000000000000', amount: 99, status: 'pending', createdAt: serverTimestamp(), test: true });
  }
};
