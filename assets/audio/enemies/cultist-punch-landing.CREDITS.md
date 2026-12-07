# Cultist punchDeath landing

- Output: `cultist-punch-landing.wav`, 0.42 s, mono PCM16 at 44.1 kHz.
- Recorded source: the project's `assets/enemies/guard/shotDeath/guard-shot-floor.wav`, derived from `rock_fall_04.wav` (hero `deathImpact`), documented in `assets/audio/hero/CREDITS.md` and `assets/enemies/guard/shotDeath/CREDITS.md`.
- License: [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). [Original sound pack](https://opengameart.org/content/75-cc0-breaking-falling-hit-sfx).
- Processing: low-pass filtering to soften the stone transient, followed by a quiet layer of deterministic band-limited noise for cloth rustle, fades and peak adjustment to -4.4 dBFS. The cloth layer uses no external recording.
- Playback: frame 05 of cultist `punchDeath`. The punch hit remains a separate effect.
