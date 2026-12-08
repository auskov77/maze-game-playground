# Crocodile, mercenary and archer animation frames

Package for owner visual acceptance. Each character has four transparent PNG frames per action (28 frames per character, 84 total).

| Character | Frame root |
| --- | --- |
| Crocodile | `crocodile/` |
| Mercenary | `mercenary/` |
| Archer | `archer/` |

Each root contains `walk`, `attack`, `victory`, `punchDeath`, `kickDeath`, `whipDeath` and `shotDeath`. Frame order is `01.png` through `04.png`. Walk wraps from 04 to 01. The other actions play once and finish on 04.

Canvas: 1152 x 896. Floor anchor: (576, 832), measured from the top left. Source atlases and review sheets are kept separately. Integration into game behavior and audio is outside this package.
