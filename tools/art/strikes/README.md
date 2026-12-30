# Fonts for the atlas packer

The two `.rfs` files contain the original four-bit coverage and advance
for printable ASCII (32–126) at every integer size from 4 through 128. A game
gets only the sizes in its recipe. The files never ship with the player.
The source fonts are Fira Sans and Cinzel, Latin weight 700 normal, from
the pinned Fontsource packages in the parent folder. See the licenses here.

Blood reads the four-byte magic RFS1, then 126 little-endian u32 offsets.
Each adjacent pair brackets one independently zlib-compressed size, starting
at size 4. The last offset is the file length. Each character has one advance
byte and a row-major mask, low nibble first. Width is advance plus four and
height is the ceiling of 29 times the size divided by 20.

For intentional font updates, use the locked dependencies in tools/art on
Apple silicon macOS and run `node tests/font-strikes.mjs --write` at the
repository root. Run it without the flag to compare against the reference.
Keep the font licenses current and check both atlas digests and displayed
text when changing glyphs. No canvas library is needed to use these files.

The two `.rfo` files are the same fonts as outlines, for programs that paint
letters of any size with [easel](../easel). After RFO1 comes one zlib stream:
the number of letters, their codes, the units of an em, the heights above and
below the line, then for each letter its advance and its curves, and last the
kerning of each pair. Write them again with
`./rend font outlines tools/art/strikes/cinzel.rfo '{"family":"cinzel"}'`, and
`fira-sans` the same way. A test in tools/art/fonts compares them with the
locked packages.
