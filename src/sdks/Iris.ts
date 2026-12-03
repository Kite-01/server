import { AppError } from "../shared/errors";
import { Http } from "./Http";
import { env } from "../shared/env";

type IrisMessages = {
  messages?: Array<{
    message: string;
    attestation: string;
    status: string;
  }>;
};

/**
 *
 * @see https://developers.circle.com/api-reference/cctp/all/get-messages-v-2
 */
export class Iris {
  private http = new Http(env.KITE_CCTP_IRIS_URL);

  attestation = async (sourceDomain: number, transactionHash: string) => {
    const response = await this.http.get<IrisMessages>(
      `/v2/messages/${sourceDomain}`,
      {
        params: {
          transactionHash,
        },
      },
    );

    if (response.statusCode === 404) return null;
    if (!response.isOk) {
      throw new AppError(
        `Circle's attestation returned ${response.statusCode}`,
      );
    }

    const found = response.data?.messages?.[0];
    if (found?.status !== "complete") return null;

    return {
      message: found.message,
      attestation: found.attestation,
    };
  };
}

export const iris = new Iris();
