// Hari Typing Guru v5 — Firebase wrapper (the only file that touches the SDK).
// Firebase JS SDK 11.1.0 (modular), downloaded from https://www.gstatic.com/firebasejs/11.1.0/
// and bundled locally in ./lib so the app shell never depends on a CDN.
import { initializeApp } from './firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  onAuthStateChanged, signOut as fbSignOut,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail
} from './firebase-auth.js';
import {
  getFirestore, doc, setDoc, updateDoc, deleteDoc, getDocFromServer, collection, getDocsFromServer,
  query, where, serverTimestamp, arrayUnion, deleteField, Timestamp, writeBatch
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
  // Email + password (no OTP / no email verification). Errors keep Firebase's e.code (auth/...).
  signUpEmail(email, password) { return createUserWithEmailAndPassword(auth, email, password); },
  signInEmail(email, password) { return signInWithEmailAndPassword(auth, email, password); },
  resetPassword(email) { return sendPasswordResetEmail(auth, email); },
  signOut() { return fbSignOut(auth); },

  // ---- student side ----
  async getUser(uid) { return plain(await getDocFromServer(doc(db, 'users', uid))); },
  // New user doc + claim this device's one free trial (trialDevices/{deviceId}) in ONE batch.
  // If the device was already used for a trial (the rules refuse the claim), the account is created
  // with trialUsed: true, i.e. its trial starts as already expired.
  async createUser(uid, { email, name, deviceId }) {
    const base = { email, name, trialStart: serverTimestamp(), lastSeen: serverTimestamp(), paid: false, devices: [deviceId] };
    try {
      const b = writeBatch(db);
      b.set(doc(db, 'users', uid), base);
      b.set(doc(db, 'trialDevices', deviceId), { uid, createdAt: serverTimestamp() });
      await b.commit();
      return { trialUsed: false };
    } catch (e) {
      if (!e || e.code !== 'permission-denied') throw e;
      await setDoc(doc(db, 'users', uid), { ...base, trialUsed: true });
      return { trialUsed: true };
    }
  },
  touch(uid, addDeviceId) {
    const patch = { lastSeen: serverTimestamp() };
    if (addDeviceId) patch.devices = arrayUnion(addDeviceId);
    return updateDoc(doc(db, 'users', uid), patch);
  },
  async getPayment(uid) { return plain(await getDocFromServer(doc(db, 'payments', uid))); },
  // v5: amount is 99, or 30 with coupon 'HARI2027' (New Year 2027 offer; firestore.rules checks both).
  createPayment(uid, { email, name, utr, amount, coupon }) {
    const d = { uid, email, name, utr, amount: amount === 30 ? 30 : 99, status: 'pending', createdAt: serverTimestamp() };
    if (d.amount === 30 && coupon) d.coupon = coupon;
    return setDoc(doc(db, 'payments', uid), d);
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
  resetTrial(uid) { return updateDoc(doc(db, 'users', uid), { trialStart: serverTimestamp(), trialUsed: deleteField() }); },
  // Frees the device(s) this student used for their free trial (deletes trialDevices docs with uid == this student).
  async resetDeviceTrial(uid) {
    const snap = await getDocsFromServer(query(collection(db, 'trialDevices'), where('uid', '==', uid)));
    if (!snap.size) return 0;
    const b = writeBatch(db);
    snap.docs.forEach(d => b.delete(d.ref));
    await b.commit();
    return snap.size;
  },
  deactivate(uid) { return updateDoc(doc(db, 'users', uid), { paid: false, paidAt: deleteField() }); },
  testPayment(u) {
    return setDoc(doc(db, 'payments', u.id), { uid: u.id, email: u.email || '', name: u.name || '', utr: '000000000000', amount: 99, status: 'pending', createdAt: serverTimestamp(), test: true });
  }
};
