# Cobalt 25 LTS migration — v3.0.0

Development branch: experimental/cobalt25. Keep main on Cobalt 23 until the new port is validated.

## Phase 1: baseline and patch audit

Use a clean upstream Cobalt 25 LTS checkout at a verified release tag. Record its exact commit and SDK version.

```sh
python3 scripts/audit-cobalt25-patches.py /path/to/cobalt25
```

The audit uses a temporary Git index and checks the existing 27 patches in installer order. A reverse-applicable patch is only a candidate for removal. A failed patch may depend on an earlier failure. Review the platform overlay and font-path script separately.

## Phase 2: minimal ARM build

- Verify Starboard API/ABI and platform registration.
- Evaluate modular build and Clang targeting the existing webOS ARM sysroot; verify libc, C++ runtime, linker and dynamic dependencies.
- Keep the existing SDK and minimum supported webOS version as compatibility targets.
- Bring up SDL/EGL, input, lifecycle and direct startup before enabling media.

## Phase 3: media and features

Port Starfish hardware video, audio, codec capability checks, seek/preroll, microphone and remote input. Re-evaluate upstream bug fixes individually. Preserve ad blocking, SponsorBlock and DeArrow behavior.

## Phase 4: validation

- Existing regression suites plus new Cobalt 25 tests.
- Test on rooted and unrooted TVs; never force root or change ownership at runtime.
- No splash screen; direct YouTube startup.
- Test startup, memory, hardware playback, codec switching, repeated seeks, resume, network recovery and shutdown.
- Use a separate test package before replacing the stable app.

## Status

Branch and patch audit utility created. No Cobalt 25 build, patch compatibility results or hardware validation yet. Existing Cobalt 23 installer and production workflows intentionally unchanged.
