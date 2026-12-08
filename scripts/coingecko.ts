import { writeFile } from "node:fs/promises";
import { Blockchains } from "../src/sdks/NearIntentsChains";

// writes the CoinGecko logos of NEAR Intents' tokens and chains to src/sdks/coingecko.json
const main = async () => {
  const tokens = (await fetch("https://1click.chaindefuser.com/v0/tokens").then(
    (response) => response.json(),
  )) as Array<{ coingeckoId?: string | null }>;

  const ids = [
    ...new Set([
      ...tokens.map((token) => token.coingeckoId),
      ...Object.values(Blockchains).map((chain) => chain.coingecko),
    ]),
  ]
    .filter((id): id is string => !!id && !id.startsWith("custom:"))
    .sort();

  const images: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += 250) {
    const params = new URLSearchParams({
      vs_currency: "usd",
      ids: ids.slice(i, i + 250).join(","),
      per_page: "250",
    });
    const response = await fetch(
      `https://api.coingecko.com/api/v3/coins/markets?${params}`,
    );
    if (!response.ok) throw new Error(`CoinGecko answered ${response.status}`);

    for (const coin of (await response.json()) as Array<{
      id: string;
      image?: string;
    }>) {
      if (coin.image) images[coin.id] = coin.image;
    }
  }

  const sorted = Object.fromEntries(Object.entries(images).sort());
  await writeFile(
    "src/sdks/coingecko.json",
    `${JSON.stringify(sorted, null, 2)}\n`,
  );
  console.log(`${Object.keys(sorted).length} of ${ids.length} logos`);
};

void main();
