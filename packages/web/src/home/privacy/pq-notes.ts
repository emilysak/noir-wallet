/**
 * The chains in Noir or coming to it, for the quantum tracker: where each stands, what works
 * today, what comes next and a dated history. We grade and write these ourselves, from each
 * project's own documents, code and releases (`sources`), never from another tracker. Nothing
 * updates them: scripts/pq-check.mjs says which to read again, and pq-checked.ts keeps the days.
 *
 * `status` follows the rules on PqStatus in pq-status.ts. An entry with `until` disappears after
 * that day (UTC).
 */
import { CHECKED_ON } from './pq-checked'
import { COMING_SOON, NOIR_CHAINS, SWAP_CHAINS, isDay } from './pq'
import { byValue, type PqAddress, type PqStatus } from './pq-status'

const DAY = 24 * 60 * 60_000
/** A chain not checked for this many days says so on the page */
export const CHECKED_WITHIN = 14

/** The newest check of any chain; each chain also shows its own */
export const PQ_CHECKED = Object.values(CHECKED_ON).sort().at(-1) ?? ''

export function checkedOn(
  id: string,
  now: number
): { readonly day: string; readonly late: boolean } {
  const day = CHECKED_ON[id] ?? ''
  return { day, late: !(now < Date.parse(`${day}T00:00:00Z`) + (CHECKED_WITHIN + 1) * DAY) }
}

export interface PastStep {
  readonly date: string
  readonly title: string
  readonly text: string
}

export interface NextStep {
  readonly when: string
  readonly title: string
  readonly text: string
  /** The last day it is still ahead, YYYY-MM-DD; without one it stays until the note changes */
  readonly until?: string
  /** The step the list of all chains shows, when that is not the first one ahead */
  readonly main?: true
}

export interface PqSource {
  readonly label: string
  readonly url: string
}

export interface ChainNotes {
  readonly name: string
  readonly symbol: string
  /** Whether users can move assets to a quantum-safe key */
  readonly status: PqStatus
  readonly address: PqAddress
  /** After the status in the chain's row: 'Testing · Q1 2027 target'. `label` stands in for the status there */
  readonly hint?: { readonly text?: string; readonly until?: string; readonly label?: string }
  readonly today: string
  readonly next: string
  /** What Noir does about it, for the panel's box on Noir */
  readonly noir: string
  /** What the status means for someone holding assets there */
  readonly meaning: string
  readonly facts: readonly (readonly [label: string, value: string])[]
  /** Newest first */
  readonly done: readonly PastStep[]
  /** Soonest first */
  readonly ahead: readonly NextStep[]
  /** The project's own pages and code behind all of the above */
  readonly sources: readonly PqSource[]
}

export interface PqChain extends ChainNotes {
  readonly id: string
}

/** Shielded ZEC signs on its own: new shielded signing is in draft (zcash/zips#1499) */
export const SHIELDED_ZEC_STATUS: PqStatus = 'planned'

const NOTES: Readonly<Record<string, ChainNotes>> = {
  zcash: {
    name: 'Zcash',
    symbol: 'ZEC',
    status: 'available',
    address: 'changes',
    hint: { label: 'Live in Noir', text: 'Transparent ZEC' },
    today:
      'since the NU8 upgrade on 17 Dec, transparent ZEC can sit at an address that only a quantum-safe signature can spend from. Shielded ZEC still uses today’s signatures.',
    next: 'quantum-safe protection for shielded ZEC. It is proposed for the NU9 upgrade, with no date.',
    noir: 'Noir 2.2.1 was ready before Zcash activated the upgrade. If you’re moving ZEC out of Shield, the amount you move becomes public. Any ZEC you leave in Shield stays private.',
    meaning:
      'The upgrade covers transparent ZEC only. You can move ZEC to a new transparent address that needs a quantum-safe Bonsai signature to spend. Older transparent addresses and all shielded ZEC keep today’s signatures. Shielded ZEC in the Ironwood pool is built so a future upgrade could recover it.',
    facts: [
      ['Keeps your address', 'No. You move ZEC to a new Quantum-Safe address'],
      ['Action today', 'Optional. Most useful for ZEC already at a transparent address'],
      ['Privacy', 'Quantum-Safe addresses are transparent; amounts show'],
      ['Works with', 'Recovery-phrase accounts, not Ledger or Keystone yet']
    ],
    done: [
      {
        date: '29 Dec 2026',
        title: 'Hinoki announced',
        text: 'Zakura, a Zcash node team, presents a quantum-safe proof system for shielded ZEC. Outside audits have started.'
      },
      {
        date: '20 Dec 2026',
        title: 'Emergency freeze drafted',
        text: 'A reserve plan to freeze the shielded pools if an attack on them looks imminent. Nothing is scheduled.'
      },
      {
        date: '18 Dec 2026',
        title: 'Shared wallets drafted',
        text: 'A draft adds quantum-safe addresses that need several people to sign.'
      },
      {
        date: '18 Dec 2026',
        title: 'Zodl adds support',
        text: 'Zodl 3.23 lets users move funds to a quantum-safe transparent address.'
      },
      {
        date: '17 Dec 2026',
        title: 'NU8 live on mainnet',
        text: 'Block 3,685,000 turns on Bonsai, a hash-based signature for transparent ZEC.'
      },
      {
        date: '15 Dec 2026',
        title: 'Noir 2.2.1 is ready for NU8',
        text: 'Move ZEC from Legacy or Shield to a Quantum-Safe transparent address.'
      },
      {
        date: '13 Dec 2026',
        title: 'Noir 2.2.0',
        text: 'Send and receive ZEC with Quantum-Safe transparent addresses where available.'
      },
      {
        date: '10 Dec 2026',
        title: 'NU8 set for the public testnet',
        text: 'Zebra 8.0.0-rc.0 schedules Bonsai addresses and the new transaction format for testing.'
      },
      {
        date: '8 Dec 2026',
        title: 'Holders back the plan',
        text: 'About 1.63M ZEC votes in a non-binding poll; over 99% favours quantum-safe signatures for transparent ZEC.'
      },
      {
        date: '7 Dec 2026',
        title: 'Bonsai specified',
        text: 'A draft ZIP sets out the hash-based signature.'
      },
      {
        date: '28 Jul 2026',
        title: 'Ironwood pool opens',
        text: 'New shielded ZEC is built so a future upgrade could recover it after a quantum break.'
      }
    ],
    ahead: [
      {
        when: 'No date',
        title: 'Bonsai audit',
        text: 'The outside security review of Bonsai is still in progress.'
      },
      {
        when: 'No date',
        title: 'Quantum-safe note encryption',
        text: 'A draft to protect shielded payment details from future decryption.'
      },
      {
        when: 'No date',
        title: 'Quantum-safe shielded ZEC',
        text: 'Hinoki, proposed for NU9, would work in today’s Ironwood pool, so ZEC there would not have to move to a new pool.'
      }
    ],
    sources: [
      { label: 'ZIP 280: NU8 on mainnet at block 3,685,000', url: 'https://zips.z.cash/zip-0280' },
      { label: 'ZIP 274: the Bonsai signature', url: 'https://zips.z.cash/zip-0274' },
      { label: 'ZIP 2005: Ironwood recoverability', url: 'https://zips.z.cash/zip-2005' },
      {
        label: 'Zebra 8.0.0 release',
        url: 'https://github.com/ZcashFoundation/zebra/releases/tag/v8.0.0'
      },
      {
        label: 'Zakura: Hinoki for shielded ZEC',
        url: 'https://x.com/ZakuraZcash/status/2137919477241217114'
      },
      { label: 'NU9 specification, in progress', url: 'https://github.com/zcash/zips/issues/1504' },
      { label: 'Draft ZIPs for shielded ZEC', url: 'https://github.com/zcash/zips/pull/1499' },
      { label: 'ZIP 48: quantum-safe shared wallets', url: 'https://zips.z.cash/zip-0048' },
      {
        label: 'Draft ZIP: emergency freeze of shielded pools',
        url: 'https://github.com/zcash/zips/pull/1540'
      },
      {
        label: 'Zodl: Navigating NU8',
        url: 'https://forum.zcashcommunity.com/t/navigating-nu8-with-zodl/60295'
      }
    ]
  },
  ethereum: {
    name: 'Ethereum',
    symbol: 'ETH',
    status: 'testing',
    address: 'open',
    hint: { text: 'Mar–Apr 2027 target', until: '2027-04-30' },
    today:
      'nothing built into mainnet. Native quantum-safe accounts run on test networks, and the smart accounts you can try today are experimental.',
    next: 'validators move to quantum-safe keys first, in the Heze and Izar upgrades. Opt-in quantum-safe accounts follow in Bogotá, which developers aim to ship around March or April 2027.',
    noir: 'We plan to offer PQ signing once Ethereum enables it. You don’t need to move your ETH today.',
    meaning:
      'Developers are testing new ways to sign transactions on Ethereum’s test networks. Your regular Ethereum account still uses its existing key.',
    facts: [
      ['Keeps your address', 'Not settled. Plans for it are still in draft'],
      ['Action today', 'None. Wait for a standard, audited wallet'],
      ['How it arrives', 'Validators first, then opt-in accounts'],
      ['Your key on-chain', 'Visible after your first transaction']
    ],
    done: [
      {
        date: '29 Dec 2026',
        title: 'Validators go first',
        text: 'Core developers split the Hegotá upgrade, so validators can switch keys before quantum-safe accounts are ready.'
      },
      {
        date: '29 Dec 2026',
        title: 'Second joint test network',
        text: 'hegota-devnet-1 starts, with signatures at 160-bit security and validator key registration.'
      },
      {
        date: '28 Dec 2026',
        title: 'Validator design on a test network',
        text: 'orb-devnet-1 runs PQ Orbit from its first block, to collect speed data for the Izar upgrade.'
      },
      {
        date: '22 Dec 2026',
        title: 'Validator path chosen',
        text: 'Core developers pick PQ Orbit for the Izar upgrade. One validator penalty that a quantum attacker could misuse will be paused from 7 Jan 2027 until Izar.'
      },
      {
        date: '17 Dec 2026',
        title: 'Upgrade scope set',
        text: 'Developers add two ways to move existing accounts to Hegotá, and aim to freeze the spec on 29 Dec.'
      },
      {
        date: '14 Dec 2026',
        title: 'Quantum-safe transactions on a test network',
        text: 'hegota-devnet-0 runs native leanSPHINCS transactions.'
      },
      {
        date: '8 Dec 2026',
        title: 'Foundation backs Q1 2027',
        text: 'The Ethereum Foundation favours Hegotá on mainnet in Q1 2027.'
      },
      {
        date: '7 Sep 2026',
        title: 'Target date named',
        text: 'The Foundation names December 2029 for a quantum-safe Ethereum, since pulled forward.'
      }
    ],
    ahead: [
      {
        when: 'No fixed date',
        title: 'Heze upgrade',
        text: 'Lets validators register quantum-safe keys. Developers discussed about 27 Jan 2027.'
      },
      {
        when: 'After Heze',
        title: 'Izar upgrade',
        text: 'Moves validators to those keys with the PQ Orbit design. Validators that have not registered would be removed. February 2027 has been discussed, with no date set.'
      },
      {
        when: 'Mar–Apr 2027 target',
        main: true,
        title: 'Bogotá upgrade',
        text: 'Opt-in quantum-safe accounts and a new transaction type. Developers aim to freeze the spec by 16 to 18 Jan.'
      }
    ],
    sources: [
      {
        label: 'Ethereum Foundation: PQAI #2',
        url: 'https://blog.ethereum.org/en/2026/12/08/pqai-2'
      },
      { label: 'Ethereum’s post-quantum plan', url: 'https://pq.ethereum.org/plan/' },
      { label: 'EIP-8141: Frame Transactions', url: 'https://eips.ethereum.org/EIPS/eip-8141' },
      {
        label: 'hegota-devnet-1 spec',
        url: 'https://notes.ethereum.org/@ethpandaops/hegota-devnet-1'
      },
      {
        label: 'Prototype accounts, not audited',
        url: 'https://github.com/ethlabs-org/PQAI-Accounts'
      },
      {
        label: 'Core developer call, 29 Dec: new upgrade order',
        url: 'https://forkcast.org/calls/acde/252'
      },
      {
        label: 'Core developer call, 22 Dec: PQ Orbit chosen',
        url: 'https://ethereum-magicians.org/t/30736'
      },
      {
        label: 'orb-devnet-1 spec',
        url: 'https://notes.ethereum.org/@ethpandaops/orb-devnet-1'
      },
      {
        label: 'EIP-8560: the validator penalty pause',
        url: 'https://eips.ethereum.org/EIPS/eip-8560'
      },
      {
        label: 'Ethereum Foundation: Protocol priorities',
        url: 'https://blog.ethereum.org/2026/09/07/protocol-priorities'
      }
    ]
  },
  'bnb-chain': {
    name: 'BNB Chain',
    symbol: 'BNB',
    status: 'testing',
    address: 'planned',
    hint: { text: 'Jan 2027 target', until: '2027-01-31' },
    today:
      'smart accounts can check quantum-safe signatures on BSC testnet since the Hooke upgrade on 21 Dec 2026. Nothing is live on mainnet.',
    next: 'the Hooke upgrade on mainnet. BNB Chain aims for mid to late January 2027, with no date scheduled yet. Later phases let existing accounts add quantum-safe keys at the same address.',
    noir: 'We plan to add PQ signing for eligible accounts. Your BNB account still uses its existing key.',
    meaning:
      'BNB Chain’s first step lets smart accounts check quantum-safe signatures. Existing BNB Smart Chain accounts keep their current signing method.',
    facts: [
      ['Keeps your address', 'Yes, in a later phase of the plan'],
      ['Action today', 'None'],
      ['First step', 'Signature checks for smart accounts, live on testnet'],
      ['Mainnet', 'Aimed at mid to late Jan 2027, not scheduled']
    ],
    done: [
      {
        date: '21 Dec 2026',
        title: 'Hooke live on testnet',
        text: 'Smart accounts on the Chapel testnet can check ML-DSA-65 and SLH-DSA signatures.'
      },
      {
        date: '17 Dec 2026',
        title: 'Testnet upgrade scheduled',
        text: 'BSC v1.8.3 and Reth-BSC v1.0.1 set the Hooke upgrade for the Chapel testnet. BEP-736 moves to ML-DSA-65.'
      },
      {
        date: '14 Dec 2026',
        title: 'Same-address keys on a devnet',
        text: 'BNB Chain’s New L1 Devnet-3 lets existing accounts opt into quantum-safe signing.'
      },
      {
        date: '11 Dec 2026',
        title: 'Wallet demo',
        text: 'An open-source demo sends BNB with quantum-safe signatures.'
      },
      {
        date: '3 Dec 2026',
        title: 'Four-phase roadmap',
        text: 'BNB Chain sets out BEP-713 and BEP-736, with a testnet targeted within 4 to 8 weeks.'
      },
      {
        date: '14 May 2026',
        title: 'First prototype',
        text: 'A test network ran ML-DSA-44 transactions and STARK-aggregated votes.'
      }
    ],
    ahead: [
      {
        when: 'Mid to late Jan 2027 target',
        title: 'Hooke on mainnet',
        text: 'BNB Chain will announce the exact time separately.'
      },
      {
        when: 'Later phases',
        title: 'Accounts, validators, votes',
        text: 'Network links, then same-address account and validator keys, then vote aggregation.'
      }
    ],
    sources: [
      {
        label: 'BNB Chain: Next steps in post-quantum security',
        url: 'https://www.bnbchain.org/en/blog/bnb-chains-next-steps-in-post-quantum-security'
      },
      {
        label: 'BNB Chain: Introducing the Hooke hard fork',
        url: 'https://www.bnbchain.org/en/blog/introducing-hooke-hardfork-testnet-changes-post-quantum-security'
      },
      { label: 'BSC v1.8.3 release', url: 'https://github.com/bnb-chain/bsc/releases/tag/v1.8.3' },
      {
        label: 'BEP-736: signature checks',
        url: 'https://github.com/bnb-chain/BEPs/blob/master/BEPs/BEP-736.md'
      },
      {
        label: 'BNB Chain: New L1 Devnet-3',
        url: 'https://www.bnbchain.org/en/blog/new-l1-devnet-3-is-coming-whats-new-and-migration-guidance'
      },
      { label: 'Wallet demo code', url: 'https://github.com/bnb-chain/erc4337-pqc-wallet-demo' },
      {
        label: 'BNB Chain: Migration report',
        url: 'https://www.bnbchain.org/en/blog/bsc-post-quantum-cryptography-migration-report'
      }
    ]
  },
  base: {
    name: 'Base',
    symbol: 'ETH',
    status: 'research',
    address: 'open',
    hint: { text: 'Q1 2027 target', until: '2027-03-31' },
    today: 'nothing live, and no public spec yet.',
    next: 'quantum-safe accounts and a way to move to them. Base’s target: Q1 2027. A 33-member working group of wallets and apps starts in January.',
    noir: 'We plan to support the upgrade once Base enables it. Your account still uses its current key.',
    meaning:
      'Base plans to test quantum-safe signatures, and a way to upgrade existing accounts, with wallet providers. Your current Base account has not changed.',
    facts: [
      ['Keeps your address', 'A migration path is planned; details not public'],
      ['Action today', 'None'],
      ['Scheme', 'NIST-standard signatures first'],
      ['Spec', 'Not published yet']
    ],
    done: [
      {
        date: '17 Dec 2026',
        title: 'Working group formed',
        text: '33 founding teams will prepare their wallets and apps, starting in January.'
      },
      {
        date: '4 Dec 2026',
        title: '2027 roadmap',
        text: 'Native signature checks and account migration in Q1 2027; the rest of the stack in H1 2027.'
      },
      {
        date: '23 Nov 2026',
        title: 'Named a 2027 priority',
        text: 'Base’s creator, Jesse Pollak, calls quantum wallet security a priority for 2027.'
      }
    ],
    ahead: [
      {
        when: 'Coming weeks',
        title: 'Spec and testnet schedule',
        text: 'Base says both will follow its 4 Dec roadmap.'
      },
      {
        when: 'Jan 2027',
        title: 'Working group starts',
        text: 'Wallets and apps prepare for quantum-safe accounts.',
        until: '2027-01-31'
      },
      {
        when: 'Q1 2027 target',
        main: true,
        title: 'Quantum-safe accounts on mainnet',
        text: 'Signature checks plus a way to move existing accounts.'
      },
      {
        when: 'H1 2027 target',
        title: 'Rest of the stack',
        text: 'Remaining network components.'
      }
    ],
    sources: [
      { label: 'Base: 2027 roadmap', url: 'https://www.base.org/blog/post-quantum-roadmap' },
      {
        label: 'Base: Post-Quantum Working Group',
        url: 'https://www.base.org/blog/post-quantum-working-group'
      },
      {
        label: 'Interview with Jesse Pollak',
        url: 'https://cointelegraph.com/interview/base-quantum-security-2027-priority-regulators-warn-risks'
      }
    ]
  },
  arbitrum: {
    name: 'Arbitrum',
    symbol: 'ETH',
    status: 'research',
    address: 'planned',
    hint: { text: '2027 proposal' },
    today: 'nothing live. Accounts still use today’s signatures.',
    next: 'Offchain Labs proposed a 2027 plan on 17 Dec that brings Ethereum’s quantum-safe accounts to Arbitrum. It needs an Arbitrum DAO vote.',
    noir: 'We plan to support PQ signing once Arbitrum enables it. Your current key still works.',
    meaning:
      'Offchain Labs has outlined how Arbitrum could add quantum-safe accounts. Arbitrum One still needs a governance vote before those changes can go live.',
    facts: [
      ['Keeps your address', 'Yes, in Offchain Labs’ proposal'],
      ['Action today', 'None'],
      ['Depends on', 'Ethereum’s Bogotá upgrade and an Arbitrum DAO vote'],
      ['Leading scheme', 'leanSPHINCS, the same as Ethereum']
    ],
    done: [
      {
        date: '17 Dec 2026',
        title: '2027 plan proposed',
        text: 'Quantum-safe keys for the Security Council, and Ethereum’s quantum-safe accounts in an ArbOS upgrade.'
      },
      {
        date: '4 Dec 2026',
        title: 'Preparation outlined',
        text: 'Offchain Labs publishes how it is preparing Arbitrum for post-quantum cryptography.'
      }
    ],
    ahead: [
      {
        when: '2027 target',
        title: 'Security Council on quantum-safe keys',
        text: 'Possible without changes to Ethereum or Arbitrum’s protocol. The work has started.'
      },
      {
        when: 'After Bogotá',
        main: true,
        title: 'Quantum-safe accounts on Arbitrum',
        text: 'An ArbOS upgrade, with leanSPHINCS as the leading scheme. Needs a DAO vote.'
      }
    ],
    sources: [
      {
        label: 'Arbitrum: Roadmap for 2027',
        url: 'https://blog.arbitrum.io/post-quantum-roadmap-2027/'
      },
      {
        label: 'Offchain Labs: Preparing Arbitrum',
        url: 'https://www.offchain.io/blog/news/Post-Quantum-Cryptography'
      }
    ]
  },
  polygon: {
    name: 'Polygon',
    symbol: 'POL',
    status: 'testing',
    address: 'open',
    hint: { text: 'Smart accounts' },
    today: 'quantum-safe signature checks run on Polygon’s devnet, a network for developers.',
    next: 'the Amoy testnet, then mainnet. Not dated yet; Polygon promises a dated roadmap in early 2027.',
    noir: 'We plan to support PQ signing for eligible accounts once Polygon enables it.',
    meaning:
      'Polygon is testing signature checks for smart accounts on a developer network. Ordinary Polygon accounts still sign transactions as before.',
    facts: [
      ['Keeps your address', 'Not settled. Smart accounts come first'],
      ['Action today', 'None'],
      ['First scheme', 'ML-DSA-65, then SLH-DSA'],
      ['Mainnet', 'After the Amoy testnet, no date yet']
    ],
    done: [
      {
        date: '3 Dec 2026',
        title: 'Live on devnet',
        text: 'Signature checks run on Polygon’s devnet: ML-DSA-65 first, SLH-DSA next.'
      },
      {
        date: '26 Oct 2026',
        title: 'Code proposed',
        text: 'Bor PR #2516 adds both verifiers. Not yet in any hard fork.'
      }
    ],
    ahead: [
      {
        when: 'No date',
        title: 'Amoy testnet',
        text: 'Public testing of the ML-DSA-65 verifier.'
      },
      {
        when: 'No date',
        title: 'Mainnet hard fork',
        text: 'Comes after Amoy. The code is still a draft, not in any scheduled fork.'
      },
      {
        when: 'Early 2027',
        title: 'Dated roadmap',
        text: 'Polygon promises a product roadmap with dates.'
      }
    ],
    sources: [
      {
        label: 'Polygon: Preparing for post-quantum cryptography',
        url: 'https://www.polygon.technology/blog/polygon-post-quantum-readiness'
      },
      { label: 'Bor pull request 2516', url: 'https://github.com/0xPolygon/bor/pull/2516' }
    ]
  },
  bitcoin: {
    name: 'Bitcoin',
    symbol: 'BTC',
    status: 'planned',
    address: 'changes',
    hint: { text: 'Drafts in Jan 2027', until: '2027-01-31' },
    today:
      'nothing built into the network. A few third-party locks exist for specialists. About 28% of all bitcoin sits at addresses whose public key is already visible on-chain (21 Dec 2026).',
    next: 'developers aim to publish draft proposals by the end of January 2027. No activation date.',
    noir: 'We plan to add Bitcoin accounts. The timing and signing options are still open.',
    meaning:
      'Developers are drafting new ways to authorize BTC payments. The January target is for proposals; Bitcoin’s users would still need to agree on an upgrade.',
    facts: [
      ['Keeps your address', 'No. You would move BTC to a new address type'],
      ['Action today', 'Don’t reuse addresses'],
      ['Keys already visible', 'About 28% of all BTC (21 Dec 2026)'],
      ['Needs', 'A soft fork that users agree to']
    ],
    done: [
      {
        date: '19 Dec 2026',
        title: 'Rival design revised',
        text: 'Hashstone replaces Hashcover and, like the main design, adds P-521 keys beside SHRINCS.'
      },
      {
        date: '18 Dec 2026',
        title: 'Quantum-safe vault tested',
        text: 'Anchorage Digital locks and spends BTC on mainnet with one-time hash signatures. It is a research test with unaudited code.'
      },
      {
        date: '17 Dec 2026',
        title: 'Main design renamed Waystone',
        text: 'It still adds quantum-safe SHRINCS signatures, but no longer requires them as a backup. The plan to block spending with P-521 keys in an emergency is dropped.'
      },
      {
        date: '10 Dec 2026',
        title: 'SHRINCS gets a number',
        text: 'The hash-based signature draft opens for review as BIP 363.'
      },
      {
        date: '7 Dec 2026',
        title: 'First design',
        text: 'A new output type that can be spent with hash-based SHRINCS signatures.'
      },
      {
        date: '3 Dec 2026',
        title: 'Top priority',
        text: 'Nine developers make quantum-safe signatures their priority, with drafts by the end of January.'
      },
      {
        date: '1 Dec 2026',
        title: 'Third-party option',
        text: 'Fireblocks publishes PQB, a hash-based lock. Ordinary nodes don’t relay its spends, so a miner has to take them directly.'
      }
    ],
    ahead: [
      {
        when: 'End Jan 2027',
        title: 'Draft proposals',
        text: 'A signature scheme, its Script integration and at least one new output type.',
        until: '2027-01-31'
      },
      {
        when: 'No date',
        title: 'Review and activation',
        text: 'Public review, then a soft fork.'
      }
    ],
    sources: [
      {
        label: 'Joint statement by nine developers',
        url: 'https://delvingbitcoin.org/t/joint-statement-on-post-quantum-signature-prioritization/3166'
      },
      {
        label: 'Waystone proposal',
        url: 'https://delvingbitcoin.org/t/waystone-bitcoin-cryptography-upgrade-proposal/3789'
      },
      {
        label: 'Hashstone proposal',
        url: 'https://delvingbitcoin.org/t/hashstone-hashcover-p-521/3835'
      },
      { label: 'BIP 363: SHRINCS', url: 'https://github.com/bitcoin/bips/pull/2407' },
      {
        label: 'Anchorage Digital: quantum-safe vault test',
        url: 'https://www.anchorage.com/press-room/moving-bitcoin-through-a-post-quantum-vault-with-the-keys-in-our-hsm'
      },
      {
        label: 'Bitcoin with visible keys, counted weekly',
        url: 'https://bitcoin-risq-list.projecteleven.com'
      }
    ]
  },
  dash: {
    name: 'Dash',
    symbol: 'DASH',
    status: 'planned',
    address: 'changes',
    hint: { text: 'Feb 2027 target', until: '2027-02-28' },
    today: 'nothing live. Addresses use today’s signatures.',
    next: 'quantum-safe addresses. Dash aims to release them in February 2027. Moving assets to them will be optional.',
    noir: 'We plan to add Dash accounts. The timing and signing options are still open.',
    meaning:
      'Dash is building quantum-safe addresses and aims to release them in February 2027. Current addresses keep using their existing keys.',
    facts: [
      ['Keeps your address', 'No. You would move DASH to a new address type'],
      ['Action today', 'None'],
      ['Your key on-chain', 'Visible after the address spends']
    ],
    done: [],
    ahead: [
      {
        when: 'Feb 2027',
        title: 'Quantum-safe addresses',
        text: 'Dash aims to release optional quantum-safe addresses.',
        until: '2027-02-28'
      }
    ],
    sources: [
      {
        label: 'Dash: Quantum-safe upgrade plan',
        url: 'https://www.dash.org/blog/dash-post-quantum-cryptography/'
      },
      {
        label: 'Dash: Draft address specification',
        url: 'https://github.com/dashpay/dips/pull/202'
      }
    ]
  },
  solana: {
    name: 'Solana',
    symbol: 'SOL',
    status: 'testing',
    address: 'planned',
    hint: { text: 'Feb 2027 target', until: '2027-02-28' },
    today:
      'nothing built into mainnet. Quantum-safe transactions run on edgenet, a public test network.',
    next: 'quantum-safe signatures on mainnet. Solana’s target: Feb 2027. A registry for backup keys is meant to let you keep your address.',
    noir: 'We plan to add Solana accounts. We haven’t set a launch date or confirmed PQ signing in Noir.',
    meaning:
      'Solana plans a new transaction format with optional quantum-safe signatures, and developers have tested prototypes. Current accounts keep using their existing keys.',
    facts: [
      ['Keeps your address', 'Planned, through a backup-key registry'],
      ['Action today', 'None on the network yet'],
      ['Your key on-chain', 'Always visible: the address is the key'],
      ['Validators', 'Quantum-safe finality, target Feb 2027']
    ],
    done: [
      {
        date: '17 Dec 2026',
        title: 'Public test network',
        text: 'edgenet turns on the new transaction format that carries quantum-safe signatures, ML-DSA-44 first.'
      },
      {
        date: '17 Dec 2026',
        title: 'Target moved up',
        text: 'Quantum-safe signing on mainnet moves from March to February 2027.'
      },
      {
        date: '16 Dec 2026',
        title: 'Speed tests',
        text: 'Anza reports about 21,000 transactions a second with ML-DSA-44 on a private prototype.'
      },
      {
        date: '14 Dec 2026',
        title: 'First app test on mainnet',
        text: 'Squads approves a shared-wallet transaction with ML-DSA-44 and Falcon-512 keys. Today’s signature still pays the fee.'
      },
      {
        date: '3 Dec 2026',
        title: 'Plan published',
        text: 'Anza commits to quantum-safe assets on mainnet by 31 Mar 2027 and consensus by the end of 2027.'
      }
    ],
    ahead: [
      {
        when: 'Dec 2026',
        title: 'Backup-key registry',
        text: 'Users register quantum-safe recovery keys in advance.',
        until: '2026-12-31'
      },
      {
        when: 'Jan 2027',
        title: 'Bigger transactions',
        text: '8 kB transactions, so larger signatures fit.',
        until: '2027-01-31'
      },
      {
        when: 'Feb 2027 target',
        main: true,
        title: 'Quantum-safe signing on mainnet',
        text: 'ML-DSA-44 signatures, and quantum-safe finality for the network.'
      },
      {
        when: 'End 2027 target',
        title: 'Quantumglow',
        text: 'Validator votes move to hash-based signatures.'
      }
    ],
    sources: [
      {
        label: 'Solana Foundation: Target moved to February',
        url: 'https://solana.com/news/solana-accelerates-post-quantum-roadmap-to-february-including-consensus'
      },
      {
        label: 'Anza: Solana’s post-quantum path',
        url: 'https://www.anza.xyz/blog/solanas-post-quantum-path-in-the-ai-era'
      },
      {
        label: 'SIMD-0759: typed transaction signers',
        url: 'https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0759-typed-transaction-signers.md'
      },
      { label: 'edgenet test network', url: 'https://edgenet.solana.com' },
      {
        label: 'Backup-key registry code',
        url: 'https://github.com/solana-program/pq-key-registry'
      }
    ]
  },
  near: {
    name: 'NEAR',
    symbol: 'NEAR',
    status: 'available',
    address: 'stays',
    hint: { label: 'Live on NEAR' },
    today:
      'any NEAR account can add a quantum-safe key and delete the old one, keeping its address.',
    next: 'quantum-safe checks for validators, starting early Feb 2027.',
    noir: 'Noir supports native NEAR accounts. Compatible accounts can add a quantum-safe ML-DSA-65 key without changing their address.',
    meaning:
      'NEAR already lets compatible wallets add a quantum-safe key to an existing account. Using a NEAR-powered swap in Noir does not change your signing key.',
    facts: [
      ['Keeps your address', 'Yes. Add a quantum-safe key, remove the old one'],
      ['Action today', 'Optional, in a compatible wallet'],
      ['In Noir', 'Native NEAR accounts; a quantum-safe key keeps the same address'],
      ['Validators', 'Hybrid checkpoints from early Feb 2027']
    ],
    done: [
      {
        date: '4 Nov 2026',
        title: 'Apps can check quantum-safe signatures',
        text: 'Voting starts for protocol 87, which lets contracts verify ML-DSA-65 signatures on mainnet.'
      },
      {
        date: '24 Aug 2026',
        title: 'Roadmap published',
        text: 'Quantum-Safe NEAR sets the path to quantum-safe consensus.'
      },
      {
        date: '20 Jul 2026',
        title: 'Quantum-safe account keys',
        text: 'Voting starts for protocol 86, which adds opt-in ML-DSA-65 keys on mainnet.'
      }
    ],
    ahead: [
      {
        when: 'Early Feb 2027',
        title: 'Hybrid checkpoints',
        text: 'nearcore 2.16 is meant to add quantum-safe validator checkpoints on mainnet.',
        until: '2027-02-28'
      },
      {
        when: 'Mar 2027',
        title: 'Enforcement',
        text: 'nearcore 2.18 is meant to make them mandatory.',
        until: '2027-03-31'
      },
      {
        when: 'Late 2027 target',
        title: 'Quantum-safe consensus',
        text: 'Efficient post-quantum consensus.'
      },
      {
        when: 'No date',
        title: 'Chain signatures',
        text: 'Quantum-safe signing for the keys NEAR holds on other chains.'
      }
    ],
    sources: [
      {
        label: 'nearcore 2.13.0 release: ML-DSA-65 keys',
        url: 'https://github.com/near/nearcore/releases/tag/2.13.0'
      },
      {
        label: 'nearcore 2.14.0 release: checks in contracts',
        url: 'https://github.com/near/nearcore/releases/tag/2.14.0'
      },
      { label: 'NEAR docs: access keys', url: 'https://docs.near.org/protocol/access-keys' },
      {
        label: 'NEAR: Quantum-safe roadmap',
        url: 'https://www.near.org/blog/near-quantum-safe-roadmap'
      },
      {
        label: 'Fireblocks: Rotating a NEAR account',
        url: 'https://www.fireblocks.com/blog/post-quantum-key-rotation-ml-dsa-near'
      },
      {
        label: 'NEAR on validator checkpoints',
        url: 'https://x.com/NEARProtocol/status/2130342907420770608'
      }
    ]
  },
  avalanche: {
    name: 'Avalanche',
    symbol: 'AVAX',
    status: 'testing',
    address: 'open',
    hint: { text: 'Smart accounts' },
    today:
      'nothing live on mainnet. Quill, a quantum-safe signer for Safe accounts, runs on a separate Avalanche test network.',
    next: 'bringing signature checks to the C-Chain. That needs audits, a community proposal and a validator vote. No date.',
    noir: 'Use Swap or add Avalanche under Settings → Networks. Your account uses standard signing.',
    meaning:
      'Ava Labs is testing quantum-safe signers for smart accounts. Your regular Avalanche account still uses its existing key.',
    facts: [
      ['Keeps your address', 'Not settled. A Safe account that adds Quill keeps it'],
      ['Action today', 'None'],
      ['Scheme', 'ML-DSA first; SLH-DSA can be added later'],
      ['Regular accounts', 'P-Chain and X-Chain signing is planned as opt-in']
    ],
    done: [
      {
        date: '17 Dec 2026',
        title: 'Quill on a test network',
        text: 'Existing Safe accounts can require a quantum-safe signature, without moving assets.'
      },
      {
        date: '7 Dec 2026',
        title: 'Working prototype published',
        text: 'Ava Labs opens its ML-DSA signature checks for the EVM to review.'
      }
    ],
    ahead: [
      {
        when: 'No date',
        title: 'Signature checks on the C-Chain',
        text: 'After audits and performance tests, through a community proposal and a validator vote.'
      },
      {
        when: 'No date',
        title: 'Quantum-safe P-Chain and X-Chain accounts',
        text: 'Native signing, opt-in at first.'
      }
    ],
    sources: [
      {
        label: 'Avalanche: Introducing Quill',
        url: 'https://www.avalanche.com/about/blog/introducing-quill-quantum-resistance-on-avalanche'
      },
      {
        label: 'Avalanche: Signature verification prototype',
        url: 'https://www.avalanche.com/about/blog/avalanche-publishes-working-proof-of-concept-post-quantum-signature-verification'
      },
      { label: 'Ava Labs: ML-DSA code', url: 'https://github.com/ava-labs/libevm/pull/329' }
    ]
  },
  'x-layer': {
    name: 'X Layer',
    symbol: 'OKB',
    status: 'available',
    address: 'planned',
    hint: { label: 'Live on X Layer', text: 'Smart accounts only' },
    today:
      'smart accounts and apps can check quantum-safe signatures on mainnet since 23 Dec 2026. Ordinary accounts, and OKX Wallet, can’t sign with one yet.',
    next: 'new quantum-safe accounts, and an upgrade for existing ones that keeps the address. X Layer has not given a mainnet date for them.',
    noir: 'Use Swap or add X Layer under Settings → Networks. Your existing key still signs payments.',
    meaning:
      'X Layer’s network can now check quantum-safe signatures, but only for smart accounts and apps built to use them. Your own account has not changed.',
    facts: [
      ['Keeps your address', 'Planned. X Layer is still testing how'],
      ['Action today', 'None'],
      ['Schemes on mainnet', 'ML-DSA-65 and SLH-DSA-SHA2-128s'],
      ['Run by', 'OKX']
    ],
    done: [
      {
        date: '23 Dec 2026',
        title: 'Signature checks on mainnet',
        text: 'X Layer turns on the same checks for real funds. Its block explorer labels transactions that use them.'
      },
      {
        date: '12 Dec 2026',
        title: 'Signature checks on testnet',
        text: 'X Layer turns on native checks for two NIST-standard schemes, with a demo and developer kit.'
      }
    ],
    ahead: [
      {
        when: 'No date',
        title: 'Quantum-safe accounts',
        text: 'New accounts and a same-address upgrade for existing ones, on X Layer and in OKX Wallet.'
      }
    ],
    sources: [
      {
        label: 'X Layer: Mainnet announcement',
        url: 'https://x.com/XLayerOfficial/status/2135683767448858902'
      },
      {
        label: 'X Layer node release: mainnet block',
        url: 'https://github.com/okx/xlayer-reth/releases/tag/v0.0.8.2'
      },
      {
        label: 'X Layer: Testnet announcement',
        url: 'https://x.com/XLayerOfficial/status/2131581096143855624'
      },
      {
        label: 'OKX: The four phases for X Layer',
        url: 'https://www.okx.com/learn/x-layer-post-quantum-verifiable'
      },
      { label: 'X Layer: Testnet demo', url: 'https://web3.okx.com/xlayer/pqc-sign' },
      {
        label: 'X Layer: Developer kit',
        url: 'https://github.com/okx/xlayer-sdk/tree/main/pqc'
      }
    ]
  },
  monad: {
    name: 'Monad',
    symbol: 'MON',
    status: 'planned',
    address: 'planned',
    hint: { text: 'Q1 2027 target', until: '2027-03-31' },
    today: 'nothing live. The proposals for quantum-safe accounts are in draft.',
    next: 'signature checks for smart accounts in January, then new keys for regular accounts. Monad’s target for both: Q1 2027.',
    noir: 'Use Swap or add Monad under Settings → Networks. Your existing key still signs payments.',
    meaning:
      'Monad plans to let you add a quantum-safe key and retire the old one at the same address. Your Monad account still uses its existing key.',
    facts: [
      ['Keeps your address', 'Yes, in the draft design'],
      ['Action today', 'None'],
      ['Schemes', 'ML-DSA and SLH-DSA, as standardized by NIST'],
      ['Validators', 'A new consensus design, target H1 2027']
    ],
    done: [
      {
        date: '9 Dec 2026',
        title: 'Target dates set',
        text: 'Signature checks in January, accounts in Q1 2027 and consensus in H1 2027.'
      },
      {
        date: '13 Nov 2026',
        title: 'First proposal, MIP-24',
        text: 'Adds checks for SLH-DSA, a hash-based signature. MIP-27 followed in December for ML-DSA.'
      },
      {
        date: '23 Oct 2026',
        title: 'Consensus research published',
        text: 'Quantum Cadence, a design for validators to agree without today’s signature certificates.'
      },
      {
        date: '28 Sep 2026',
        title: 'Roadmap published',
        text: 'Accounts come first, because they control users’ funds.'
      }
    ],
    ahead: [
      {
        when: 'Jan 2027 target',
        title: 'Signature checks',
        text: 'Lets smart accounts verify quantum-safe signatures.',
        until: '2027-01-31'
      },
      {
        when: 'Q1 2027 target',
        main: true,
        title: 'New keys for existing accounts',
        text: 'Add a quantum-safe key and retire the old one at the same address.'
      },
      {
        when: 'H1 2027 target',
        title: 'Quantum-safe consensus',
        text: 'How validators agree on blocks.'
      }
    ],
    sources: [
      { label: 'Monad: Targets for 2027', url: 'https://monad.xyz/blog/pqai-readiness-q1-2027' },
      {
        label: 'Monad docs: Post-quantum security',
        url: 'https://docs.monad.xyz/developer-essentials/post-quantum'
      },
      { label: 'MIP-24: SLH-DSA checks', url: 'https://mips.monad.xyz/MIPs/MIP-24' },
      {
        label: 'MIP-27: ML-DSA checks',
        url: 'https://github.com/monad-xyz/MIPs/blob/main/MIPs/MIP-27.md'
      }
    ]
  },
  optimism: {
    name: 'Optimism',
    symbol: 'ETH',
    status: 'research',
    address: 'planned',
    hint: { text: '2027 target', until: '2027-12-31' },
    today: 'nothing live. Accounts still use today’s signatures.',
    next: 'quantum-safe accounts that follow Ethereum’s upgrade. Optimism’s target: 2027, with wallets moved by 2029. It needs governance approval.',
    noir: 'Use Swap or add Optimism under Settings → Networks. Your existing key still signs payments.',
    meaning:
      'Optimism plans to adopt Ethereum’s quantum-safe accounts as they ship. You don’t need to do anything yet.',
    facts: [
      ['Keeps your address', 'Planned; details not final'],
      ['Action today', 'None'],
      ['Depends on', 'Ethereum’s upgrade and Optimism governance'],
      ['Scheme', 'leanSPHINCS, the same as Ethereum']
    ],
    done: [
      {
        date: '16 Dec 2026',
        title: 'Plan moved up to 2027',
        text: 'Block signing and account support come first. Public test networks will open before mainnet.'
      }
    ],
    ahead: [
      {
        when: '2027 target',
        title: 'Quantum-safe accounts and block signing',
        text: 'Arrives through normal network upgrades, if governance approves.'
      },
      {
        when: '2029 target',
        title: 'Wallets finish moving',
        text: 'An Ethereum-wide effort, not Optimism’s alone.'
      }
    ],
    sources: [
      {
        label: 'Optimism: Accelerating the roadmap',
        url: 'https://optimism.io/blog/accelerating-the-post-quantum-roadmap-for-op-stack-chains'
      },
      {
        label: 'Optimism: First roadmap',
        url: 'https://optimism.io/blog/a-post-quantum-roadmap-for-the-superchain'
      }
    ]
  },
  'robinhood-chain': {
    name: 'Robinhood Chain',
    symbol: 'ETH',
    status: 'research',
    address: 'planned',
    hint: { text: 'No date yet' },
    today: 'nothing live. Accounts still use today’s signatures.',
    next: 'Robinhood says it will upgrade Robinhood Chain alongside Arbitrum, whose proposed 2027 plan follows Ethereum’s. It gives no date.',
    noir: 'Use Swap or add Robinhood Chain under Settings → Networks. Your current key still works.',
    meaning:
      'Robinhood plans to launch Robinhood Chain’s quantum-safe upgrade together with Arbitrum’s, which builds on Ethereum’s. Nothing changes for accounts until then.',
    facts: [
      ['Keeps your address', 'Yes, in the proposal for Arbitrum chains'],
      ['Action today', 'None'],
      ['Depends on', 'Ethereum’s Bogotá upgrade, then Arbitrum’s'],
      ['Leading scheme', 'leanSPHINCS, the same as Ethereum']
    ],
    done: [
      {
        date: '22 Dec 2026',
        title: 'Robinhood commits to upgrade',
        text: 'It is working with Offchain Labs and will launch the Robinhood Chain upgrade alongside Arbitrum’s.'
      },
      {
        date: '17 Dec 2026',
        title: 'Plan proposed for Arbitrum chains',
        text: 'Offchain Labs sets out a 2027 path that each Arbitrum-based chain can choose to adopt.'
      }
    ],
    ahead: [
      {
        when: 'After Bogotá',
        title: 'Upgrade alongside Arbitrum',
        text: 'Quantum-safe accounts, launched together with Arbitrum’s. No date yet.'
      }
    ],
    sources: [
      {
        label: 'Robinhood: Preparing for post-quantum',
        url: 'https://x.com/RobinhoodCrypto/status/2135441141482786997'
      },
      {
        label: 'Arbitrum: Roadmap for 2027',
        url: 'https://blog.arbitrum.io/post-quantum-roadmap-2027/'
      },
      {
        label: 'Robinhood Chain docs: Built on Arbitrum',
        url: 'https://docs.robinhood.com/chain/'
      }
    ]
  },
  hyperevm: {
    name: 'HyperEVM',
    symbol: 'HYPE',
    status: 'testing',
    address: 'planned',
    hint: { text: 'No mainnet date' },
    today:
      'nothing live on mainnet. On Hyperliquid’s test network, an account can add a quantum-safe key and use it on HyperEVM since 24 Dec 2026.',
    next: 'a technical proposal in Q1 2027. Hyperliquid has not given a mainnet date.',
    noir: 'Your HyperEVM signing key stays the same. Use Swap or add HyperEVM under Settings → Networks.',
    meaning:
      'On Hyperliquid’s test network, an account can add a quantum-safe key and keep its address. Its payments then need both keys, on HyperEVM and on HyperCore, the trading side. Your account on mainnet has not changed.',
    facts: [
      ['Keeps your address', 'Yes, on the test network'],
      ['Action today', 'None'],
      ['Scheme', 'SLH-DSA, used together with today’s key'],
      ['Mainnet', 'No date yet']
    ],
    done: [
      {
        date: '24 Dec 2026',
        title: 'HyperEVM joins the test',
        text: 'Hyperliquid’s example code sends a HyperEVM payment signed with both keys on the test network.'
      },
      {
        date: '20 Dec 2026',
        title: 'Test on HyperCore',
        text: 'Hyperliquid’s test network lets accounts add an SLH-DSA key and sign with both keys.'
      },
      {
        date: '4 Dec 2026',
        title: 'Named a top priority',
        text: 'Hyperliquid says a technical proposal will come in Q1 2027.'
      }
    ],
    ahead: [
      {
        when: 'Q1 2027 target',
        title: 'Technical proposal',
        text: 'How user and validator signatures will change.'
      },
      {
        when: 'No date',
        title: 'Mainnet',
        text: 'Quantum-safe keys for real funds on Hyperliquid.'
      }
    ],
    sources: [
      {
        label: 'Hyperliquid: Announcement',
        url: 'https://x.com/HyperliquidX/status/2128757622732197970'
      },
      {
        label: 'Hyperliquid docs: SLH-DSA keys on testnet',
        url: 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/core-endpoint'
      },
      {
        label: 'Hyperliquid: Example code',
        url: 'https://github.com/hyperliquid-dex/slh-auth-example'
      },
      {
        label: 'Hyperliquid docs: HyperEVM',
        url: 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm'
      }
    ]
  },
  gnosis: {
    name: 'Gnosis',
    symbol: 'xDAI',
    status: 'research',
    address: 'open',
    hint: { text: 'No date yet' },
    today: 'nothing built into the chain. Accounts still use today’s signatures.',
    next: 'no dated plan for accounts. The community is discussing how to prepare its own treasury and bridge keys.',
    noir: 'You can use Gnosis in Swap or add it under Settings → Networks. Your account uses standard signing.',
    meaning:
      'Gnosis has shown a quantum-safe signature in a demo, and its community is discussing first steps. Nothing has changed for your account.',
    facts: [
      ['Keeps your address', 'Not published yet'],
      ['Action today', 'None'],
      ['Network', 'Preparing to join the Ethereum Economic Zone'],
      ['Spec', 'Not published yet']
    ],
    done: [
      {
        date: '11 Dec 2026',
        title: 'Key review proposed',
        text: 'A forum proposal to map GnosisDAO’s keys and rehearse quantum-safe owners for its Safe accounts.'
      },
      {
        date: '4 Nov 2026',
        title: 'Signature demo',
        text: 'Gnosis checks a Falcon signature on a test rollup and uses the answer on mainnet.'
      }
    ],
    ahead: [
      {
        when: 'No date',
        title: 'Decision on the key review',
        text: 'The proposal is still under discussion on the GnosisDAO forum.'
      }
    ],
    sources: [
      {
        label: 'GnosisDAO forum: Preparing for post-quantum keys',
        url: 'https://forum.gnosis.io/t/should-gnosisdao-prepare-its-safes-and-infrastructure-for-post-quantum-keys-before-hegota/12894'
      },
      {
        label: 'Gnosis: Building One Ethereum',
        url: 'https://www.gnosis.io/blog/building-one-ethereum-at-gnosis-chain'
      },
      { label: 'Gnosis docs: Timeline', url: 'https://docs.gnosis.io/eez/timeline' }
    ]
  },
  plasma: {
    name: 'Plasma',
    symbol: 'XPL',
    status: 'none',
    address: 'none',
    today: 'nothing live. Accounts use today’s signatures.',
    next: 'no public plan. Plasma’s docs don’t mention quantum-safe signatures.',
    noir: 'Use Swap or add Plasma under Settings → Networks. No account upgrade is needed today.',
    meaning:
      'We found no quantum-safe plan in Plasma’s docs. That doesn’t mean your assets are at risk today, only that there is no date to watch.',
    facts: [
      ['Keeps your address', 'No plan published'],
      ['Action today', 'None']
    ],
    done: [],
    ahead: [],
    sources: [{ label: 'Plasma docs', url: 'https://docs.plasma.org/' }]
  },
  berachain: {
    name: 'Berachain',
    symbol: 'BERA',
    status: 'none',
    address: 'none',
    today: 'nothing live. Accounts use today’s signatures.',
    next: 'no public plan. Berachain’s docs don’t mention quantum-safe signatures.',
    noir: 'Use Swap or add Berachain under Settings → Networks. No account upgrade is needed today.',
    meaning:
      'We found no quantum-safe plan in Berachain’s docs. That doesn’t mean your assets are at risk today, only that there is no date to watch.',
    facts: [
      ['Keeps your address', 'No plan published'],
      ['Action today', 'None']
    ],
    done: [],
    ahead: [],
    sources: [{ label: 'Berachain docs', url: 'https://docs.berachain.com/' }]
  }
}

export interface Milestone {
  readonly when: string
  readonly chain: string
  readonly text: string
  readonly until: string
}

/** Network upgrades to watch, soonest first */
export const PQ_UPCOMING: readonly Milestone[] = [
  {
    when: 'Mid to late Jan 2027',
    chain: 'bnb-chain',
    text: 'Hooke would let smart accounts check PQ signatures on the live network.',
    until: '2027-01-31'
  },
  {
    when: 'End of Jan 2027',
    chain: 'bitcoin',
    text: 'Developers aim to publish draft proposals for PQ signing.',
    until: '2027-01-31'
  },
  {
    when: 'Jan 2027',
    chain: 'monad',
    text: 'Smart accounts could start verifying PQ signatures.',
    until: '2027-01-31'
  },
  {
    when: 'Early Feb 2027',
    chain: 'near',
    text: 'Validators plan to use PQ signatures to confirm the network’s history.',
    until: '2027-02-28'
  },
  {
    when: 'Feb 2027',
    chain: 'solana',
    text: 'Users could opt in to PQ signing on the live network.',
    until: '2027-02-28'
  },
  {
    when: 'Q1 2027',
    chain: 'base',
    text: 'Base aims to let existing accounts switch to PQ signing.',
    until: '2027-03-31'
  },
  {
    when: 'Q1 2027',
    chain: 'monad',
    text: 'Users could change signing keys and keep their address.',
    until: '2027-03-31'
  },
  {
    when: 'Q1 2027',
    chain: 'hyperevm',
    text: 'Hyperliquid plans to publish its technical proposal.',
    until: '2027-03-31'
  },
  {
    when: 'Mar–Apr 2027',
    chain: 'ethereum',
    text: 'Bogotá could let users opt in to PQ accounts.',
    until: '2027-04-30'
  },
  {
    when: '2027',
    chain: 'optimism',
    text: 'Adoption depends on Ethereum’s upgrade and a governance vote.',
    until: '2027-12-31'
  },
  {
    when: '2027',
    chain: 'arbitrum',
    text: 'Arbitrum One needs a DAO vote to adopt the proposed changes.',
    until: '2027-12-31'
  }
]

/** Whether something dated is still ahead: it stays up through its last day, UTC */
export function isAhead(item: { readonly until?: string }, now: number): boolean {
  return !isDay(item.until) || now < Date.parse(`${item.until}T00:00:00Z`) + DAY
}

const withNotes = (id: string): PqChain => ({ id, ...NOTES[id] })

const inOrder = (ids: readonly string[]) => ids.map(withNotes).sort(byValue)

/** The chains in Noir */
export const NOIR_PQ: readonly PqChain[] = inOrder([...NOIR_CHAINS, ...SWAP_CHAINS])
/** Those users choose in Swap or add themselves; the page counts them as in Noir */
export const SWAP_PQ: readonly PqChain[] = NOIR_PQ.filter(({ id }) => SWAP_CHAINS.includes(id))
/** The chains coming to Noir */
export const SOON_PQ: readonly PqChain[] = inOrder(COMING_SOON)
export const PQ_CHAINS: readonly PqChain[] = inOrder([
  ...NOIR_CHAINS,
  ...SWAP_CHAINS,
  ...COMING_SOON
])
