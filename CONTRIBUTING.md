# How to contribute to DuMalEngine

First of all, thanks for taking the time to contribute to **DuMalEngine** (based on OpenAWE)!

## Did you find a bug?
* Ensure the bug was not already reported by searching under [issues](https://github.com/cassiomc1/DuMalEngine/issues).
* If you are unable to find an open issue for the problem, [open a new one](https://github.com/cassiomc1/DuMalEngine/issues/new).
* Include a clear title, reproduction steps, OS/browser info, and whether the issue affects the **Native C++ core** or the **Three.js Web SDK / Studio (`web/`)**.

## Did you write a patch?
* Open a Pull Request describing the problem and solution, referencing any related issue.
* For **Web / Three.js** changes, please ensure `cd web && npm run typecheck && npm test && npm run build && npm run build:lib` passes cleanly.
* For **Native C++** changes, please ensure CMake builds cleanly and `ctest --output-on-failure` passes.

## License
All contributions are submitted under the project's [GPL-3.0-or-later](LICENSE) license.
