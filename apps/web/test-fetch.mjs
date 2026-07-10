import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

async function fetchWithCurl(url) {
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";
  const command = `curl.exe -k -L --max-time 10 --tlsv1.2 -A "${ua}" "${url}"`;
  const { stdout } = await execAsync(command, { maxBuffer: 10 * 1024 * 1024 });
  return stdout;
}

async function main() {
  console.log("Testing fetchExternalUrl with example.com...");
  try {
    const html = await fetchWithCurl("https://example.com");
    console.log(`Success! Got ${html.length} bytes`);
    console.log("First 200 chars:", html.substring(0, 200));
  } catch (err) {
    console.error("Failed:", err.message);
  }

  console.log("\nTesting searchDuckDuckGo...");
  try {
    const html = await fetchWithCurl("https://html.duckduckgo.com/html/?q=test");
    console.log(`Success! Got ${html.length} bytes`);
    // Check if we got search results
    const hasResults = html.includes("result__a");
    console.log("Has search results:", hasResults);
  } catch (err) {
    console.error("Failed:", err.message);
  }
}

main();
