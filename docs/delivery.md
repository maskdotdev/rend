# Exports, hot reload, and OTA

[Plan](../README.md) · [Runtime design](architecture.md) · [Blood evidence](blood-feasibility.md) · [Roadmap](roadmap.md)

Author one Blood game. Export the game and its capabilities for each platform. Choose the delivery route separately for each change. The game package can contain all client logic, even on a target where that package must ship inside the reviewed app.

## What runs today

The [local development preview](preview.md) delivers game modules, images, materials and shader edits to running clients. The loopback service builds from a source snapshot, preflights changed game code and asks each host to report the revision it presented. Native desktop uses SDL and OpenGL, the browser uses WebGL 2 and the mobile previews use OpenGL ES and an interpreter. These are development backends. The service and test tools live on the workstation.

The launcher's session token controls local commands. Content hashes identify build inputs and replay checksums catch damaged files.

The [installed Wispwake demo](milestone-5.md) has its own signed feed, independent of the development preview. Native and browser shells pin the publisher key and a playable base, verify downloaded Blood modules and assets, and keep a local record of the trial and the confirmed game. A publisher can withdraw a release under a newer sequence. Run `./rend ota report` for the route by target. This proves local behavior on an internal channel. The production requirements below still apply.

## What an export promises

An export builds from a locked source revision, asset inventory, Blood toolchain, selected modules, shader toolchain, target SDK, and distribution profile. It reports per-module size, shared dependencies, required permissions, unresolved features, compatible shell versions, and the exact output IDs. Keep platform signing separate from compiling and testing.

Use explicit evidence labels for each target. **Compiled** means the toolchain produced code. **Linked** means the host and dependencies fit together. **Ran** identifies a specific runner and workload. **Packaged** requires an installable artifact. **Device verified** requires a test on named hardware. **Approved** requires a real platform decision. A green result at one level cannot fill another.

### Target map

The [Blood target table](https://github.com/anomalyco/blood/blob/dev/docs/targets.md) describes the development branch. Check it against the [pinned compiler source](https://github.com/anomalyco/blood/blob/v0.0.19/compiler/codegen/target_profile.blood) before changing tools. The [local evidence](blood-feasibility.md) is for a tiny rule. **No Rend app has shipped on any target.**

| Target | Proposed path | Proof still required for a game export |
| --- | --- | --- |
| macOS | Arm64 native Blood shell, Metal rendering. Test x64 separately if included. | Windowed app, gamepad, file permissions, signed bundle, clean install, update and recovery |
| Linux | Start with x86-64 and Vulkan, test arm64 separately | Native build and execution, supported distributions, dependencies, controller and driver matrix |
| Windows | x64 native shell and Direct3D 12 first. Blood marks Windows experimental. | Real Windows build, link, installer, DPI, gamepad, graphics, dependency and update tests |
| Web | Blood Wasm, a thin browser adapter, WebGL 2 baseline, optional WebGPU later | Real page boot and input, mobile browsers, audio unlock, cache atomicity, storage eviction, suspend, reconnect and offline behavior |
| iPhone and iPad | Blood arm64 static library in an Apple app, Metal, platform lifecycle and store adapters. The tested toolchain uses an iOS 17 floor. | Install on real phone and tablet, touch and keyboard, safe areas, thermal behavior, backgrounding, review of the update mechanism |
| Android | Blood arm64 shared library with minimal Android glue. The tested toolchain uses API 28 as the native minimum. | App bundle, target SDK compliance, page sizes and ABI support, GPU coverage, lifecycle, battery, and real-device recovery |
| Xbox | Licensed toolchain and private platform adapter. Confirm console generations and execution options with the program. | Partner access, native code generation or approved host, kit, graphics and shader compiler, users, saves, suspend, commerce, certification |
| PlayStation 4 | Confirm current PS4 title eligibility and obtain the appropriate Sony tools. Keep a private adapter. | PS4-specific toolchain, kit and publishing path, controller and account handling, shaders, saves, certification |
| Nintendo Switch | Request Switch access separately. Plan a licensed toolchain and private adapter. | Approved hardware, memory limits, docked and handheld transitions, input, suspend, graphics and certification |

There is no verified public Blood console target in the profiles reviewed. Try an approved native Blood target and C interface first. Evaluate a licensed host running a packaged portable Blood core if the SDK and platform permit it. A missing route is a documented compiler or platform work item. A desktop build that shares the CPU architecture provides no console assurance.

Start platform discovery alongside the first desktop experiments. Keep private SDK code and documentation in access-controlled projects. Use public conformance cases for common behavior and restricted runners for vendor checks. [Xbox program and resources](https://learn.microsoft.com/en-us/xbox/gdk/docs/gdk-dev/development-downloads/access-resources?view=gdk-2604) · [PlayStation registration](https://sonyinteractive.com/en/news/blog/showing-your-game-to-playstation/) · [Nintendo process](https://developer.nintendo.com/the-process)

SDL is a candidate for low-level input, windows, and graphics. Its [PS4 port](https://wiki.libsdl.org/SDL3/README-ps4) and [Switch port](https://wiki.libsdl.org/SDL3/README-switch) require private access. The [Xbox path](https://wiki.libsdl.org/SDL3/README-gdk) requires the licensed GDKX. Validate each graphics path and shader toolchain separately.

## Select headroom per game

A game declares what it uses now and what it deliberately reserves. These are conceptual capabilities, separate from the compiler permissions that control access to the OS.

| Example | Active | Reserved and costed | Absent |
| --- | --- | --- | --- |
| Tiny offline game | Sprite drawing, text, touch and controller, local saves | One optional color effect | Networking, purchases, 3D physics, map streaming |
| Fractara test client | Sprite layers, UI, maps, audio cues, gateway, material parameters, replay support | Extra particle and light capacity for a later event | 3D physics, mesh skinning, commerce in the test world |

Require a reason and a cost for reservations. A reserved graphics operation is a documented engine facility. Do not conceal unreleased app functionality. Check compatibility against the **installed fleet** by shell and channel. A package can stage on supported builds while older compatible packages remain available to other supported clients. When the server requires a newer protocol, direct unsupported shells to the required platform update.

### Example change report

| Change | Engineering decision | Delivery decision |
| --- | --- | --- |
| New monster art, localized text, or light color | Validate references, size, rating, memory, and existing features | Eligible for content delivery subject to review and the platform profile |
| Fix a Blood target-selection rule | Rebuild the game module. Replay old and new command traces. | Logic update only where the channel permits that change. Otherwise bundle it in a platform release. |
| Add a new shader program | Cook and validate stage, bindings, and variants on every GPU profile | Treat downloaded shader code separately from material parameters. Bundle or review by default until the target route is established. |
| Add a native physics module or new device permission | Current shell lacks the capability | New shell and required platform review |
| Change server-side damage | Exercise server tests and protocol compatibility | Server release. Client changes follow their own delivery rules. |

The exporter can find missing capabilities and classify changes. It cannot decide how a reviewer will interpret new gameplay. Unknown classifications require review or a normal platform update. Keep a record of the distribution profile and review rationale used for each channel.

### Store constraints to design around

- **Apple.** App Review Guideline 2.5.2 restricts downloaded code that introduces or changes functionality. The developer agreement allows certain interpreted code under conditions. Review both for the actual change. Shipping an interpreter alone establishes no permission. A hollow launcher also risks minimum-functionality issues. Ship a useful starter experience, disclose required initial downloads, and handle refusal or loss of connectivity. [Review guidelines](https://developer.apple.com/app-store/review/guidelines/#software-requirements) · [Developer agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) · [Background Assets](https://developer.apple.com/documentation/backgroundassets)
- **Google Play.** The policy restricts self-updates and external executable downloads, with a qualified interpreter or virtual-machine exception. Runtime code must still comply with Play policies. Play Asset Delivery packages assets and excludes executable code. Keep logic and asset routes distinct. [Device and network abuse policy](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en) · [Play Asset Delivery](https://developer.android.com/guide/playcore/asset-delivery)
- **Console and desktop stores.** Use approved patch and content channels until each program confirms what the title may load. Review directly distributed desktop builds separately from store builds. Preserve the ability to ship a fully bundled game on every target.
- **Web.** Publish immutable assets under versioned paths. Switch the manifest atomically. Pin open sessions to a compatible set until a safe reload. Prove that a cached shell never combines an old loader with incompatible new assets.

## Development hot reload

1. Watch source, content, and shader dependencies. Build the smallest affected set into a new revision. Keep compiler output and player data separate.
2. Each connected target acknowledges receipt, validates compatibility, and prepares a candidate off the active path. Validate resources and shader creation before replacing the previous view.
3. At a safe tick, checkpoint state. Restore directly for a compatible change or run an explicit, tested migration on a copy. Coordinate input cancellation for pointer or layout changes. Preserve in-flight request IDs. Never resend an earlier attack on activation.
4. Acknowledge the **presented** revision per target, with build, transfer, restore, and presentation timings. A newer save supersedes an unfinished one. Report targets that remain on an earlier version. Tests wait for a particular revision instead of sleeping.
5. A failed build, shader, or restore leaves the working game intact. For an incompatible development edit, offer a clean restart at a named fixture. Record the revision transition or close the prior case and begin a fresh one at activation.

Use a portable module first so the most frequently edited code can reload across hosts. Use a separate, persistent incremental build directory per target. The [edit experiment](blood-feasibility.md#how-fast-was-a-real-edit) found a large difference between ordinary and frozen builds of the same rule. Validate the exact artifact that each target loads. Blood also documents [native development reload images](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/ffi.md). Benchmark that path where supported. Keep the development loader and its privileged controls out of retail builds.

## Player update and recovery

```text
known working → fetched → verified → staged → trial launch → confirmed
                               ↘ reject        ↘ restore previous compatible set
```

- Pin a trusted root and channel. Authenticate metadata and verify each immutable artifact, size, and relationship before use. Include release sequence, expiry, package identity, shell range, capabilities, protocol, asset set, save schema, and rollback compatibility. Protect against stale metadata, mixed releases, compromised keys, interrupted transfers, and archive expansion. Evaluate an established update implementation against [The Update Framework](https://theupdateframework.io/docs/security/).
- Blood's [security policy](https://github.com/anomalyco/blood/blob/v0.0.19/.github/SECURITY.md) describes pre-alpha limitations and warns against production use of its unaudited cryptography and TLS. Use maintained platform or vetted library implementations for trust and transport. Keep release keys inaccessible to builds, games, and ordinary test agents.
- Download only missing chunks into bounded staging storage. Refuse incomplete sets. Apply at a safe point. Keep the prior package and matching save until the new one has opened a usable screen and passed local health checks. Distinguish a bad boot from a server outage. Persist trial status across process death.
- On failure, restore the last compatible local package and state without lowering the accepted release sequence. For withdrawal, publish newer authenticated metadata authorizing the earlier content or removing a bad version. Refuse a downgrade that would corrupt a save or conflict with the server. Never rewind authoritative inventory or transactions.
- Start with an internal channel and staged rollout. Exercise bad signatures, wrong title or channel, mixed assets, missing headroom, low disk, interrupted writes, bad migrations, a crash loop, unavailable service, and withdrawal. Review incident and rollback evidence before widening delivery.

Fractara's existing mobile updater is a reference for staging, trial boots, and withdrawal. The new format, executable policy, and state restore must earn their own tests.
