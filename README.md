# Odd One Out — Offline Social Deduction Party Game (Android)

An offline-ready Android social deduction party game built for **Pass-and-Play** (single phone) and **Hotspot / Local Wi-Fi Multiplayer** (zero internet required; friends can join via Chrome/Safari by scanning a QR code—no app install needed!).

## Features
- **360 Handcrafted Question Pairs** across 6 categories (*Numbers & Habits*, *People in This Room*, *Food & Lifestyle*, *Pop Culture & Media*, *Wild & Hypothetical*, *Spicy & Confessions*) with matching answer formats and overlapping plausible ranges.
- **Pass & Play Mode:** Single-device play for 3–12 players with privacy handoff screens, optional discussion timer, group accusation voting, and persistent player names/scores.
- **Hotspot Multiplayer Mode:** Embedded local HTTP server (`NanoHTTPD`) on port `8080` + offline QR code generator (`ZXing`). Turn on your phone's Mobile Hotspot, tap **Host Hotspot Room**, and friends scan the QR code or type the local IP in their browser (or join from the app).
- **Custom Question Creator:** Add your own inside-joke question pairs anytime.
- **Zero-Setup GitHub Auto-Build:** Push to GitHub and download the compiled `.apk` straight from the **Actions** tab.

---

## How to Auto-Compile the APK on GitHub (No Android Studio Needed)

1. **Unzip** `OddOneOut-PartyGame-Android.zip` on your computer or phone.
2. Create a **new repository** on [GitHub](https://github.com/new) (Public or Private).
3. Upload **all files and folders** from inside the unzipped folder directly to the root of your repository (make sure `.github/workflows/build-apk.yml`, `app/`, `build.gradle.kts`, and `settings.gradle.kts` are at the top level!).
   - *Tip:* If uploading via the GitHub web UI, drag and drop the contents—or push with Git:
     ```bash
     git init
     git add .
     git commit -m "Initial commit"
     git branch -M main
     git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
     git push -u origin main
     ```
4. Open the **Actions** tab in your GitHub repository.
5. Click the running **Build Android APK** workflow (it starts automatically on push to `main`/`master`, or click **Run workflow** manually).
6. Once the build finishes (~2–3 minutes), scroll down to **Artifacts** and download **`OddOneOut-Android-APK`**.
7. Unzip the downloaded artifact to get `app-debug.apk`, transfer it to your Android phone, and install it!

---

## How to Play Over Hotspot
1. On the Host phone, turn on **Mobile Hotspot** (mobile data can be OFF—no internet is used).
2. Have friends connect their phones to your Hotspot Wi-Fi.
3. Open **Odd One Out** → tap **Host Hotspot Room** → enter your name → tap **Start Hotspot Server**.
4. Show the **QR Code** (or local URL like `http://192.168.43.1:8080`) to your friends.
5. Friends scan the QR code in their camera/browser (or open the app and tap **Join Hotspot Room**) to enter the lobby and play!
