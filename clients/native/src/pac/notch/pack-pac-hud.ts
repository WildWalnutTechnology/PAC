// oxlint-disable-next-line effecttsgo/node-builtin-import -- Rolldown runs before the desktop Effect runtime exists.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolve watch paths relative to the desktop package during bundling.
import * as NodePath from "node:path";
import { Rolldown } from "vite-plus/pack";

// The panel runs in a sandboxed, network-free renderer. Emit it beside its preload
// in both watch and release builds, with no dependency on the external checkout.
export const pacHud = (): Rolldown.Plugin => ({
  name: "pac:agent-hud",
  async generateBundle() {
    const root = NodePath.resolve("pac-hud");
    const bundle = await Rolldown.rolldown({
      input: NodePath.resolve(root, "index.tsx"),
      platform: "browser",
      // The panel loads a single local stylesheet, including the shared avatar styles.
      moduleTypes: { ".css": "empty" },
      transform: { define: { "process.env.NODE_ENV": '"production"' } },
      onwarn(warning, warn) {
        if (warning.code === "UNRESOLVED_IMPORT") throw new Error(warning.message);
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
      },
    });
    try {
      const { output } = await bundle.generate({
        format: "es",
        codeSplitting: false,
        minify: true,
      });
      const panel = NodePath.join(root, "panel.css");
      const styles = [panel];
      this.addWatchFile(panel);
      for (const file of await bundle.watchFiles) {
        this.addWatchFile(file);
        if (file.endsWith(".css")) styles.push(file);
      }
      this.emitFile({
        type: "asset",
        fileName: "pac-hud/panel.css",
        source: (await Promise.all(styles.map((path) => NodeFSP.readFile(path, "utf8")))).join(
          "\n",
        ),
      });
      this.emitFile({ type: "asset", fileName: "pac-hud/index.js", source: output[0].code });
      const copy = async (source: string, name: string) => {
        const path = NodePath.resolve(root, source);
        this.addWatchFile(path);
        this.emitFile({
          type: "asset",
          fileName: "pac-hud/" + name,
          source: await NodeFSP.readFile(path),
        });
      };
      for (const file of ["index.html", "vendor/LICENSE", "vendor/NOTICE.md"]) {
        await copy(file, file);
      }
      const fonts = "../../web/src/pac/fonts";
      await copy(fonts + "/Montserrat-VF.ttf", "assets/Montserrat-VF.ttf");
      await copy(fonts + "/OFL.txt", "assets/Montserrat-OFL.txt");
      const cast = "../../packages/pac-mascot/src/cast/assets";
      const { default: sharp } = await import("sharp");
      // CastAvatar resolves these relative to index.js. Keep 2x pixels for the largest
      // 32px avatar and retain the 6×4 frame grid. Search uses idle plus a magnifier.
      const clips = [
        "portrait",
        "idle",
        "running",
        "thinking",
        "computerRunning",
        "controllingComputer",
        "needYou",
      ];
      for (const id of await NodeFSP.readdir(NodePath.resolve(root, cast), {
        withFileTypes: true,
      })) {
        if (!id.isDirectory()) continue;
        await Promise.all(
          clips.map(async (clip) => {
            const file = id.name + "/" + clip + ".webp";
            const path = NodePath.resolve(root, cast, file);
            this.addWatchFile(path);
            const width = clip === "portrait" ? 64 : 6 * 64;
            const source = await sharp(path).resize(width).webp({ quality: 90 }).toBuffer();
            this.emitFile({ type: "asset", fileName: "pac-hud/assets/" + file, source });
          }),
        );
      }
      for (const file of await NodeFSP.readdir(NodePath.resolve(root, "vendor/assets"))) {
        await copy("vendor/assets/" + file, "assets/" + file);
      }
    } finally {
      await bundle.close();
    }
  },
});
