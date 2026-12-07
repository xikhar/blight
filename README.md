# BLIGHT

A browser soulslike demo: an armoured knight, a siege gatehouse, and one boss in the hall beyond the gate. Built with three.js and Vite.

## Run

```
npm install
npm run dev
```

Then open http://localhost:5190. For a production build: `npm run build`, then `npm run preview`.

## Controls

| Input | Action |
|---|---|
| W A S D | Move (hold Shift to walk) |
| Mouse | Camera (click the view to capture the mouse, Esc to release) |
| J / left mouse | Light attack (three in a row ends in a spin) |
| K (hold to charge) | Heavy attack |
| L / right mouse | Guard |
| Space | Roll, or backstep when standing still |
| F | Jump |
| R | Drink from the flask |
| Q / middle mouse | Lock on / off |
| Tab | Next lock target |
| E | Interact, hold to skip a cutscene |
| U / Shift+U | Volume / mute |
| I | Show or hide the controls |

Controllers with the standard layout work too: left stick move, right stick camera, RB light, RT heavy, LB/LT guard, B roll, A interact, X flask, Y jump, R3 lock on.

This branch is the release build: debug keys, developer panels and URL switches are disabled.
