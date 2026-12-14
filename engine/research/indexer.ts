import { chunkResearchReport } from '../index/researchChunker.js'
import type { IndexStore } from '../index/store.js'
import type { EmbedClient } from '../index/embedClient.js'

export async function indexResearchReport(
  content: string,
  filePath: string,
  store: IndexStore,
  embedClient: EmbedClient,
): Promise<number> {
  const chunks = chunkResearchReport(filePath, content)
  let indexed = 0

  for (const chunk of chunks) {
    // A chunk whose embedding fails is stored with no vector, as the code and project indexes store one: keywords still
    // find it. Until F330 it was left out, so a report indexed while the embedding server was down was found by nothing.
    let embedding: number[] = []
    try {
      embedding = await embedClient.embed(chunk.content)
    } catch (err) {
      console.log(`[research] chunk "${chunk.name}" of ${filePath} has no vector, so only keywords find it: ${err}`)
    }
    store.insertChunk(chunk, embedding)
    indexed++
  }

  return indexed
}
