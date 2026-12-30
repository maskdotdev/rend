# Rend Studio

Unzip **Rend-Studio.zip** and open a terminal in the extracted folder. If a minimal Ubuntu installation has no archive manager, run `sudo apt-get install unzip`, then `unzip Rend-Studio.zip` and `cd Rend-Studio`. On an Apple silicon Mac or a Linux computer, run this check first. It lists missing tools without installing anything.

```sh
./studio --check
```

If you chose **Save code** in [online Studio](https://rend.unyth.com/#build), unzip the saved project too. Copy the two saved Blood files into `examples/foxfire/src`. Take both from the same download. Otherwise, start with the included game.

```sh
./studio
```

The first start installs the project's npm dependencies, and the pinned Blood compiler and packages. Once the terminal prints a link, open [Studio](http://127.0.0.1:4317/#build). Foxfire opens first. Try lowering `GRAVITY` from 7 to 6, choose **Apply changes** and tap to jump. Choose **Offline game** for a single HTML file. Press Ctrl+C in the terminal to stop Studio.

## Install missing tools

Studio needs Node.js 22.16 or newer with npm, Git, Clang with WebAssembly support and the LLVM WebAssembly linker. If you already have these tools, the check above will find them on your PATH. You can also set `BLOOD_CLANG` and `BLOOD_WASM_LD` to the full paths of your compiler and linker.

### Mac

Use an Apple silicon Mac with macOS 15 or later. Install the [Xcode Command Line Tools](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools/) if needed.

```sh
xcode-select --install
```

After the installer finishes, [Homebrew](https://brew.sh/) can install [Node.js](https://formulae.brew.sh/formula/node) and [LLD](https://formulae.brew.sh/formula/lld), which provides `wasm-ld`. Skip anything you already have.

```sh
brew install node lld
./studio --check
```

If the check still asks for Clang with WebAssembly support, install [Homebrew LLVM](https://formulae.brew.sh/formula/llvm) and run the check again. Studio tries each compiler until one can build WebAssembly. It prints the compiler and linker it selected. If you set `BLOOD_CLANG` or `BLOOD_WASM_LD`, Studio checks only your choice for that tool. Unset that variable to resume automatic detection.

```sh
brew install llvm
./studio --check
```

### Linux

Use x86-64 or arm64. On Ubuntu 26.04 you can install the build tools with the commands below.

```sh
sudo apt-get update
sudo apt-get install nodejs npm git curl ca-certificates build-essential clang-20 lld-20 tar util-linux
./studio --check
```

For other distributions, use [Node.js with npm](https://nodejs.org/en/download) and [LLVM 20](https://apt.llvm.org/) or newer.

## Windows and mobile

Use [online Studio](https://rend.unyth.com/#build) to play, try the preset builds, run tests and save a project. This launcher does not support Windows or WSL2. To compile your own edits, open your saved project on macOS or Linux.

## Inside the kit

The kit includes [Rend at the pinned revision](https://github.com/maskdotdev/rend/tree/{{revision}}), Studio, the web renderer, the editable Foxfire project, and the finished Grand Siege player. No external game checkout or account is required. See the [developer guide](site/README.md) for manual startup and test commands.
