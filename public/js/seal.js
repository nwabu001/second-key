// Delivers a seal to Solana from this browser. The server signs it: it holds the
// key, and only its own signature counts, so nobody here can change what it says.
// It goes from here because free Solana servers turn shared hosts like ours away.
const ask = async (rpc, method, params) => {
  const response = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const { result, error } = await response.json();
  if (error || result === undefined) throw new Error(error?.message ?? 'no answer');
  return result;
};
const wait = (ms) => new Promise((go) => setTimeout(go, ms));

/** `sign` and `tell` are calls to our server. Resolves once Solana has confirmed it. */
export async function deliverSeal({ rpc, n }, sign, tell, solana = ask, pause = 2000) {
  const { value } = await solana(rpc, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
  const { wire, tx } = await sign({ n, blockhash: value.blockhash });
  if (!wire) return; // someone else already did it
  await solana(rpc, 'sendTransaction', [wire, { encoding: 'base64' }]);
  for (let i = 0; i < 20; i++) {
    await wait(pause);
    const status = (await solana(rpc, 'getSignatureStatuses', [[tx]])).value[0];
    if (status?.err) throw new Error('Solana refused it');
    if (status && status.confirmationStatus !== 'processed') return tell({ n, blockhash: value.blockhash, tx });
  }
  throw new Error('not confirmed in time');
}
