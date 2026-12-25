# Autotuner

A tuner for ukulele, guitar and electric guitar. It listens through the microphone and tells you whether to tighten or loosen each string.

- **One string**: pluck a string and it works out which one it is. Tap a tuning peg to lock on to one string.
- **Strum all**: strum every open string once and see which ones are off.
- 29 tunings, a choice of microphone, reference notes, and an adjustable A (415 to 466 Hz).

## iPhone

Open <https://lmerc1l.github.io/Autotuner/> in Safari, tap Share, then Add to Home Screen. It works offline after the first visit.

## Windows

[Download Autotuner.exe](https://github.com/lMerc1l/Autotuner/releases/latest/download/Autotuner.exe) and open it. It needs no installation. Windows may warn that the publisher is unknown, because the file isn't signed: choose More info, then Run anyway.

Keyboard: `1` to `7` pick a string, `A` or `Esc` goes back to auto-detect, `H` plays the note.

## Working on it

The app is plain HTML, CSS and JavaScript in `web/`, with no build step. `desktop/` wraps the same files in a Windows window.

    npm start      # serve it at http://localhost:8080
    npm test       # pitch accuracy on simulated strings
    GOOS=windows GOARCH=amd64 go build -ldflags "-s -w -H windowsgui" -o Autotuner.exe ./desktop

Pushing to the default branch publishes `web/` to GitHub Pages. The program's icon and version live in `desktop/winres`; after changing them run `go-winres make --arch amd64` in `desktop/`.
