# Trying the app on a real Windows computer

About 30 minutes. Everything below the line "Needs an account" uses your own Claude subscription and GitHub account.

## Prepare

1. Install [Node.js LTS](https://nodejs.org/en/download) and [Git for Windows](https://git-scm.com/downloads/win), both with the default options.
2. Open PowerShell and run:

   ```powershell
   git clone --branch windows-support https://github.com/ufukcimen/ens491demo.git
   ```

3. Open the new `ens491demo` folder in Explorer.

## Without an account

- [ ] Double-clicking `start-app.bat` opens the app in the browser. (Note any warning Windows shows.)
- [ ] Setup shows Git and Node.js as ready.
- [ ] Practice mode: create a project, approve the plan, run the first task, approve it. It ends as merged.
- [ ] Start two tasks and cancel one. It stops within a few seconds and can be cleaned up.
- [ ] Close the black window. The app stops, and starts again with a double click; the project is still there.

## Needs an account

- [ ] Install Claude Code from the Setup screen, then sign in from there. The status becomes "Ready".
- [ ] Connect GitHub (sign in, or paste a token). After a restart of the app it is still connected.
- [ ] Create a small real project in a private repository and run its first task to the pull request.
- [ ] Approve it: the pull request is merged on GitHub and the project folder shows the new files.
- [ ] *Open the project* starts the result, and stopping it works.
- [ ] Cancel a running real task. In Task Manager no `claude.exe` is left from it.

## If something fails

Note the step and the message on the screen, and keep the folder `C:\Users\<you>\.ai-delivery\projects\<project>\logs`.
Keys are not written to the logs, but look through them before you share them.
