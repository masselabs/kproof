import { ArrowUpRight, SealCheck } from '@phosphor-icons/react';
import { useCuLanguage } from './CuLanguage';
import type { VerifierContract } from '../contract';

/**
 * The verifier contract on its chain, linked to the chain's explorer. With
 * `verified`, it also states that this contract verified the proof.
 */
export default function CuChainProof({ contract, verified }: { contract: VerifierContract; verified: boolean }) {
  const { t } = useCuLanguage();
  const chain = contract.chainName;
  return (
    <div className="cu-chain-proof" data-verified={verified}>
      {verified && (
        <strong className="cu-chain-proof-title">
          <SealCheck size={18} weight="fill" />
          {t('{chain} 컨트랙트에서 검증됨', { chain })}
        </strong>
      )}
      <span className="cu-chain-proof-label">{t('{chain} 검증 컨트랙트', { chain })}</span>
      <a className="cu-chain-proof-address" href={contract.url} target="_blank" rel="noopener noreferrer">
        <code>{contract.address}</code>
        <ArrowUpRight size={12} />
      </a>
    </div>
  );
}
