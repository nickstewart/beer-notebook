# Beer Notebook

A web app (PWA) for a group of friends to taste and score alcohol-free beers
together. Live at **https://notebook.paddyswater.com/**.

Plain HTML, CSS and JavaScript, with no build step. Sign-in and shared data use
Google Firebase (free Spark plan), loaded from Google's CDN.

## Files

| File | What it is |
| --- | --- |
| `index.html`, `styles.css` | The page and its styles (light and dark) |
| `app.js` | The screens |
| `store.js` | Sign-in, shared data and offline sync |
| `logic.js` | Scoring rules, formatting and backup reading |
| `config.js` | Firebase settings (not secret) |
| `firestore.rules` | Security rules: who can read and write what |
| `beers.json` | Starting list of beers |
| `service-worker.js` | Offline copy of the app |
| `manifest.webmanifest`, `icons/` | Home Screen name and icons |
| `CNAME` | Custom domain for GitHub Pages |

## How scoring works

- A person's score for a beer is the average of the categories they filled in.
- A beer's group average is the average of those, so everyone counts once.
- A brewery's average is the average of its scored beers.

## Where the data lives

| Firestore document | Contents |
| --- | --- |
| `members/{email}` | The invite list: `name`, `admin` |
| `scores/{uid}` | All of one person's scores and notes |
| `beers/{id}` | Beers added in the app |

The admin is the member whose `admin` field is `true`. That can only be set in
the Firebase console. **`firestore.rules` is not deployed automatically:** after
changing it, paste it into Firebase console → Firestore Database → Rules →
Publish.

## Changing things

- **Beers:** add them in the app, or add an entry with a new, unique `id` to
  `beers.json`. Never change or reuse an `id`: scores are linked to it.
- **App files:** also change `CACHE_VERSION` in `service-worker.js`.
- **Firebase library version:** change it in `store.js`, `index.html` and
  `service-worker.js` together.

## Good to know

- The Spark plan sends only 5 sign-in emails a day in total. Google sign-in has
  no such limit.
- On `localhost` the app uses Firebase's local emulators, never the real data.
