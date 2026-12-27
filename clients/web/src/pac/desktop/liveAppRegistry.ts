const views = new Map<string, string>();

export function registerAppView(environmentId: string, windowId: string, id: string) {
  const key = JSON.stringify([environmentId, windowId]);
  views.set(key, id);
  return () => {
    if (views.get(key) === id) views.delete(key);
  };
}

export function appViewId(environmentId: string, windowId: string) {
  return views.get(JSON.stringify([environmentId, windowId]));
}
