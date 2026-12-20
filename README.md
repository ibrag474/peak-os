# Peak OS

Peak OS is a browser-centric operating system project built on Debian. This
repository contains System Settings with Wi-Fi and live output volume controls.

With Node.js 26 LTS and npm installed, run:

```sh
npm install
npm run dev
```

Run `npm run dev:system` in a Linux Mint terminal to try read-only NetworkManager scanning.

Open [System Settings](http://127.0.0.1:5173/) in Firefox and sign in with `peak` and the temporary
password printed in the terminal. Choose **Sound** to control the default playback output in your
PipeWire session through `wpctl`. Choose **Documentation** to browse Help. In the PeakOS
workspace, the handbook is also available at `../new-docs/index.html`. A standalone checkout includes
[local Help](docs/index.html).
