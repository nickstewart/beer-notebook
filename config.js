/* Firebase settings for Beer Notebook.
 *
 * These come from the Firebase console (Project settings → Your apps). They are not secret: what protects the data is firestore.rules.
 */
export const firebaseConfig = {
  apiKey: 'AIzaSyCKU56USH9n-jr1Pyeu9o2vw3BAqnwFpkk',
  authDomain: 'beer-notebook-f58c4.firebaseapp.com',
  projectId: 'beer-notebook-f58c4',
  storageBucket: 'beer-notebook-f58c4.firebasestorage.app',
  messagingSenderId: '61553088279',
  appId: '1:61553088279:web:c9fc1a0aba47d8a0ea4952'
};

/* On a computer, http://localhost uses Firebase's local emulators, never the
   real data. */
export const useEmulators = ['localhost', '127.0.0.1'].includes(location.hostname);
