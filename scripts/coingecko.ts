import { Blockchains } from "../src/sdks/NearIntentsChains";
import { writeFile } from "node:fs/promises";

const main = async () => {
  const tokens = (await fetch("https://1click.chaindefuser.com/v0/tokens", {
    signal: AbortSignal.timeout(15_000),
  }).then((response) => response.json())) as Array<{
    coingeckoId?: string | null;
  }>;

  const images: Record<string, string> = {};
  const ids = [
    ...new Set([
      ...tokens.map((token) => token.coingeckoId),
      ...Object.values(Blockchains).map((chain) => chain.coingecko),
    ]),
  ]
    .filter((id): id is string => !!id && !id.startsWith("custom:"))
    .sort();

  for (let i = 0; i < ids.length; i += 250) {
    const params = new URLSearchParams({
      vs_currency: "usd",
      ids: ids.slice(i, i + 250).join(","),
      per_page: "250",
    });

    const url = `https://api.coingecko.com/api/v3/coins/markets?${params}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      throw new Error(`CoinGecko answered ${response.status}`);
    }

    const json = (await response.json()) as Array<{
      id: string;
      image?: string;
    }>;

    for (const coin of json) {
      if (coin.image) {
        images[coin.id] = coin.image;
      }
    }
  }

  const sorted = Object.fromEntries(Object.entries(images).sort());

  await writeFile(
    `${import.meta.dir}/../src/sdks/coingecko.json`,
    `${JSON.stringify(sorted, null, 2)}\n`,
  );

  console.log(`${Object.keys(sorted).length} of ${ids.length} logos`);
};

// the build runs this, so a failure keeps the logos already committed
main().catch((error) => {
  console.warn(`Kept the existing logos: ${error}`);
});
