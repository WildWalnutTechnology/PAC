/** Reserved for adapters which supply a private backend explicitly. */
export interface IngressConfig {
  controlPlaneUrl: string;
  serverId: string;
  token: string;
}
