#!/usr/bin/env python3
"""Check the current YouTube TV player in rex-addons' sandbox. No account or running server needed."""
import os
from pathlib import Path
import subprocess
import tempfile

addon = Path(__file__).resolve().parents[1] / "addons" / "youtube"
# Use the shipped code in the host's JS runtime, including its fetch allowlist and time limit.
# Do not evaluate downloaded YouTube scripts in Node or expose any real addon storage.
with tempfile.TemporaryDirectory() as work:
    folder = Path(work) / "youtube"
    folder.mkdir()
    (folder / "manifest.json").write_bytes((addon / "manifest.json").read_bytes())
    original = (addon / "main.js").read_text()
    if original.count("export default {") != 1:
        raise SystemExit("Expected one YouTube addon export")
    (folder / "main.js").write_text(original.replace("export default {", "const addon = {") + """
export default {
  ...addon,
  async items() {
    const player = await playerScript();
    const result = solve(transformer(player.code));
    if (!result.n || result.n === SAMPLE.n || !result.sig || result.sig === SAMPLE.sig)
      throw new Error("YouTube player " + player.id + " did not transform both sample values");
    console.log("YouTube player " + player.id + " passed both sample checks");
    return [];
  }
};
""")
    try:
        run = subprocess.run([os.environ.get("REX_ADDONS_BIN", "rex-addons"), "check", str(folder)], timeout=60)
    except FileNotFoundError:
        raise SystemExit("Install rex-addons or set REX_ADDONS_BIN to the executable")
    except subprocess.TimeoutExpired:
        raise SystemExit("YouTube player check timed out after 60 seconds")
    raise SystemExit(run.returncode)
