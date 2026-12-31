import { isPacProduct } from "./pac/product";
import { PAC_WEBSITE_URL } from "./pac/website";

export const PRIVACY_POLICY_URL = isPacProduct()
  ? `${PAC_WEBSITE_URL}/privacy`
  : "https://t3.codes/privacy-policy";
