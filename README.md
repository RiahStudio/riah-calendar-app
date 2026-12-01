# Riah Calendar

A fast, dark month calendar for Android. Tap a day to see what's on it, tap an
event to open the day list, and add things with the pink button. It works fully
offline: your events live on your phone.

Two looks, picked in **Settings > Look**:

- **Riah** (default): dark grid, pink today ring, Space Grotesk and Space Mono.
- **Boring Ass**: plain photocopy grays and system fonts, for people who want
  a calendar that stays out of the way.

Both looks follow the Dark theme switch.

## Run it

It's a plain web app wrapped with [Capacitor](https://capacitorjs.com/).

- In a browser: open `index.html`. That's the whole app.
- On Android: `npm install`, `npx cap copy android`, then build from
  `android/` with Android Studio or `./gradlew assembleDebug`.

Release signing reads `keys/keystore.properties` three folders above
`android/app`; without it the release build is simply unsigned.

## Ads and analytics

The ad IDs in `adManager.js` and `strings.xml` are Google's public test IDs,
and the Mixpanel token in `mixpanel-client.js` is empty, so a fresh build shows
test ads and sends no analytics. Put your own in if you ship it.

## License

MIT. See `LICENSE`.
