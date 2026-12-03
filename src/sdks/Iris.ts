import { AppError } from "../shared/errors";
import { env } from "../shared/env";
import { Http } from "./Http";

type IrisMessages = {
  messages?: Array<{ message: string; attestation: string; status: string }>;
};

/**
 * Circle's attestation API for CCTP V2
 * @see https://developers.circle.com/api-reference/cctp/all/get-messages-v-2
 */
export class Iris {
  private http = new Http(env.KITE_CCTP_IRIS_URL);

  // null until Circle has attested the burn
  attestation = async (sourceDomain: number, transactionHash: string) => {
    const response = await this.http.get<IrisMessages>(
      `/v2/messages/${sourceDomain}`,
      { params: { transactionHash } },
    );
    if (response.statusCode === 404) return null;
    if (!response.isOk) {
      throw new AppError(
        `Circle's attestation API answered ${response.statusCode}`,
      );
    }

    const found = response.data?.messages?.[0];
    if (found?.status !== "complete") return null;
    return { message: found.message, attestation: found.attestation };
  };
}

export const iris = new Iris();
