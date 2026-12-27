// Each separate module costs a loopback request in the iOS WebView. Keep recovery independent
// of React, and keep the EPUB entry independent of main and its connection side effects.
export const pacAppChunks = {
  groups: [
    {
      name: "pac-boot",
      test: /modulepreload-polyfill|preload-helper|[/\\]pac[/\\](?:product|connection[/\\]phoneStartup|bots[/\\]botReload)\.ts$|[/\\]lib[/\\](?:bootError|chunkReloadGuard)\.ts$/,
      priority: 30,
    },
    { name: "pac-shared", tags: ["$initial" as const], minShareCount: 2, priority: 20 },
    { name: "pac-app", test: /[/\\]src[/\\]main\.tsx$/, priority: 10 },
    { name: "pac-home", test: /[/\\]pac[/\\]desktop[/\\]index\.tsx$/, priority: 5 },
    { name: "pac-thread", test: /[/\\]components[/\\]ThreadRouteView\.tsx$/, priority: 3 },
  ],
};
