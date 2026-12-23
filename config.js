/* Firebase settings for Beer Notebook.
 *
 * Paste the values from the Firebase console here (Project settings → Your
 * apps). They are not secret: what protects the data is firestore.rules.
 */
export const firebaseConfig = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: ''
};

/* On a computer, http://localhost uses Firebase's local emulators, never the
   real data. */
export const useEmulators = ['localhost', '127.0.0.1'].includes(location.hostname);
