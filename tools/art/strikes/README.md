# Source fonts for the atlas packer

The five WOFF2 files are unmodified Latin normal subsets from Fontsource
5.3.1. Fira Sans 600 is used by the standalone font checks. Fira Sans and Cinzel at weight 700 keep the fractional advances and
kerning used for labels and counters. The outlined capital grids use Fira
Sans 800 and Cinzel 900. Each file comes from the corresponding package's
`files/` directory, with its original name. The two family licenses here
apply to both the outlines and the bitmap strikes. These inputs are for
the build tools only.

## Bitmap strikes

These two developer assets contain the original four-bit coverage and advance
for printable ASCII (32–126) at every integer size from 4 through 128. A game
gets only the sizes in its recipe. The files never ship with the player.
The source fonts are Fira Sans and Cinzel, Latin weight 700 normal, from
the pinned Fontsource packages in the parent folder. See the licenses here.

Blood reads the four-byte magic RFS1, then 126 little-endian u32 offsets.
Each adjacent pair brackets one independently zlib-compressed size, starting
at size 4. The last offset is the file length. Each character has one advance
byte and a row-major mask, low nibble first. Width is advance plus four and
height is the ceiling of 29 times the size divided by 20.

These files are finished. A browser canvas drew them once from the locked
fonts, and the script is only in the history, at `a9cf838b` in
`tests/font-strikes.mjs`. For another font or size, put a `.ttf` file into
the project, which Blood draws itself. Keep the font licenses current.

## Outlines

The two `.rfo` files store the weight 700 Latin outlines and kerning from
the same locked fonts. To regenerate one, run
`./rend font outlines tools/art/strikes/cinzel.rfo '{"family":"cinzel"}'`.
Use `fira-sans` in both places for the other family. The font tests compare
both files byte for byte with a fresh export.
