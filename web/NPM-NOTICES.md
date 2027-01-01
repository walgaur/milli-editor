# npm packages without a licence file

These projects publish npm packages that name their licence (MIT) but don't contain its
text. Their notices are here, each taken from the `LICENSE` file of the project's source;
`scripts/third-party-licenses.sh` adds them to `THIRD_PARTY_LICENSES.md`, and stops the build
at a bundled package with neither a text nor a line in this table.

| Packages                 | Copyright                     | Source                                      |
| ------------------------ | ----------------------------- | ------------------------------------------- |
| `@excalidraw/excalidraw` | Copyright (c) 2020 Excalidraw | github.com/excalidraw/excalidraw `LICENSE`  |
| `@radix-ui/*`            | Copyright (c) 2022 WorkOS     | github.com/radix-ui/primitives `LICENSE`    |
| `@uiw/*`                 | Copyright (c) 2021 uiw        | github.com/uiwjs/react-codemirror `LICENSE` |

Each of them is under this licence:

```
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
