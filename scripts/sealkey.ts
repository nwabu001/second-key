// Makes a key for sealing the book on Solana's test network. It holds test SOL
// only, which has no value. Don't reuse a wallet of yours here.
import { generateKeyPairSync } from 'node:crypto';
import { toBase58 } from '../public/shared/solana.js';

const pair = generateKeyPairSync('ed25519');
const seed = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
const pub = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
console.log(`Address, for the faucet:\n  ${toBase58(new Uint8Array(pub))}\n\nSEAL_SECRET, for your server's secrets. Don't share it or commit it:\n  ${toBase58(new Uint8Array(Buffer.concat([seed, pub])))}`);
