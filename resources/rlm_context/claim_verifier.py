"""
Claim Verifier — post-generation citation validation.

After the LLM produces a response with inline citations ([filename:N]),
this module extracts cited claims and verifies they are actually supported
by the referenced chunk content using keyword overlap scoring.

This runs as a lightweight background check — no additional LLM call needed
for the basic verification. For high-confidence verification, an optional
LLM-based NLI check can be enabled.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Optional


@dataclass
class CitationClaim:
    """A single cited claim extracted from the response."""
    text: str
    citation_id: str  # e.g. "[report.pdf:3]"
    filename: str
    chunk_index: int  # 1-based
    start_pos: int  # position in response text
    end_pos: int


@dataclass
class VerificationResult:
    """Result of verifying a single citation."""
    claim: CitationClaim
    chunk_content: Optional[str]  # The actual chunk content (if found)
    score: float  # 0.0 to 1.0 — keyword overlap confidence
    verified: bool  # True if score > threshold
    reason: str  # Human-readable explanation


@dataclass
class VerificationReport:
    """Complete verification report for a response."""
    total_citations: int
    verified_count: int
    unverified_count: int
    uncited_claims_detected: int
    results: list[VerificationResult] = field(default_factory=list)

    @property
    def verification_rate(self) -> float:
        if self.total_citations == 0:
            return 0.0
        return self.verified_count / self.total_citations


# ─── Citation Pattern ──────────────────────────────────────────────────────────

# Matches [filename:N] patterns
_CITATION_PATTERN = re.compile(r'\[([^\]]+?):(\d+)\]')

# Matches sentences or clauses that precede a citation
_CLAIM_PATTERN = re.compile(
    r'([^.!?\n]*?)\s*(\[[^\]]+?:\d+\])',
    re.DOTALL
)


def extract_citations(response: str) -> list[CitationClaim]:
    """
    Extract all citation references from a response text.
    
    Returns list of CitationClaim objects with the claim text
    (sentence/clause preceding the citation) and citation metadata.
    """
    claims: list[CitationClaim] = []
    
    for match in _CLAIM_PATTERN.finditer(response):
        claim_text = match.group(1).strip()
        citation_id = match.group(2)
        
        # Parse the citation ID
        cit_match = _CITATION_PATTERN.match(citation_id)
        if not cit_match:
            continue
        
        filename = cit_match.group(1)
        chunk_index = int(cit_match.group(2))
        
        # Skip very short claims (likely just formatting)
        if len(claim_text) < 10:
            continue
        
        claims.append(CitationClaim(
            text=claim_text,
            citation_id=citation_id,
            filename=filename,
            chunk_index=chunk_index,
            start_pos=match.start(),
            end_pos=match.end(),
        ))
    
    return claims


def verify_citation(
    claim: CitationClaim,
    chunk_content: str,
    threshold: float = 0.15,
) -> VerificationResult:
    """
    Verify a single citation claim against its referenced chunk content.
    
    Uses keyword overlap scoring:
    - Extract significant words from the claim
    - Check how many appear in the chunk content
    - Score = matched_words / total_claim_words
    
    Args:
        claim: The citation claim to verify
        chunk_content: The text of the referenced chunk
        threshold: Minimum score to consider verified (default 0.15)
    
    Returns:
        VerificationResult with score and verification status
    """
    if not chunk_content:
        return VerificationResult(
            claim=claim,
            chunk_content=None,
            score=0.0,
            verified=False,
            reason="Referenced chunk not found in registry",
        )
    
    # Tokenize claim and chunk
    claim_words = _significant_words(claim.text)
    chunk_words = set(_significant_words(chunk_content))
    
    if not claim_words:
        return VerificationResult(
            claim=claim,
            chunk_content=chunk_content[:200],
            score=0.0,
            verified=False,
            reason="Claim contains no significant words",
        )
    
    # Count overlapping words
    matched = sum(1 for w in claim_words if w in chunk_words)
    score = matched / len(claim_words)
    
    # Also check for key phrases (2-grams)
    claim_bigrams = _bigrams(claim.text.lower())
    chunk_text_lower = chunk_content.lower()
    bigram_hits = sum(1 for bg in claim_bigrams if bg in chunk_text_lower)
    bigram_score = bigram_hits / max(len(claim_bigrams), 1)
    
    # Combined score (word overlap + bigram presence)
    combined_score = (score * 0.6) + (bigram_score * 0.4)
    
    verified = combined_score >= threshold
    
    if verified:
        reason = f"Claim supported by chunk content (score: {combined_score:.2f})"
    else:
        reason = (
            f"Low overlap between claim and referenced chunk "
            f"(score: {combined_score:.2f}, threshold: {threshold})"
        )
    
    return VerificationResult(
        claim=claim,
        chunk_content=chunk_content[:200],
        score=combined_score,
        verified=verified,
        reason=reason,
    )


def verify_response(
    response: str,
    chunk_registry: dict[str, str],
    threshold: float = 0.15,
) -> VerificationReport:
    """
    Verify all citations in a response against a chunk registry.
    
    Args:
        response: The LLM's response text
        chunk_registry: Mapping of citation IDs (e.g. "[file.pdf:3]") to chunk content
        threshold: Minimum score to consider a citation verified
    
    Returns:
        VerificationReport with per-citation results
    """
    claims = extract_citations(response)
    results: list[VerificationResult] = []
    verified_count = 0
    
    for claim in claims:
        chunk_content = chunk_registry.get(claim.citation_id, "")
        result = verify_citation(claim, chunk_content, threshold)
        results.append(result)
        if result.verified:
            verified_count += 1
    
    # Detect uncited factual claims (sentences with numbers/dates but no citation)
    uncited = _count_uncited_factual_claims(response, claims)
    
    return VerificationReport(
        total_citations=len(claims),
        verified_count=verified_count,
        unverified_count=len(claims) - verified_count,
        uncited_claims_detected=uncited,
        results=results,
    )


# ─── Helpers ───────────────────────────────────────────────────────────────────

def _significant_words(text: str) -> list[str]:
    """Extract significant words (length > 3, not stopwords)."""
    stopwords = {
        'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can',
        'her', 'was', 'one', 'our', 'out', 'has', 'have', 'had', 'been',
        'this', 'that', 'with', 'from', 'they', 'will', 'would', 'there',
        'their', 'what', 'about', 'which', 'when', 'make', 'like', 'time',
        'just', 'know', 'take', 'come', 'could', 'than', 'look', 'only',
        'into', 'also', 'more', 'some', 'other', 'very', 'after', 'most',
    }
    words = re.findall(r'[a-z0-9]+', text.lower())
    return [w for w in words if len(w) > 3 and w not in stopwords]


def _bigrams(text: str) -> list[str]:
    """Extract word bigrams from text."""
    words = re.findall(r'[a-z0-9]+', text)
    words = [w for w in words if len(w) > 2]
    return [f"{words[i]} {words[i+1]}" for i in range(len(words) - 1)]


def _count_uncited_factual_claims(
    response: str, cited_claims: list[CitationClaim]
) -> int:
    """
    Heuristic: count sentences containing numbers/dates/percentages
    that don't have a citation.
    """
    # Split into sentences
    sentences = re.split(r'[.!?]\s+', response)
    # Positions of cited text
    cited_positions = set()
    for claim in cited_claims:
        cited_positions.update(range(claim.start_pos, claim.end_pos))
    
    # Pattern for factual-looking claims
    factual_pattern = re.compile(
        r'(\$[\d,.]+|\d+%|\d{4}|\d+\.\d+|increased|decreased|grew|declined|revenue|profit)'
    )
    
    uncited_count = 0
    pos = 0
    for sentence in sentences:
        sent_start = response.find(sentence, pos)
        if sent_start == -1:
            continue
        pos = sent_start + len(sentence)
        
        # Check if this sentence overlaps with any citation
        sent_range = set(range(sent_start, sent_start + len(sentence)))
        if sent_range & cited_positions:
            continue  # Has a citation
        
        # Check if it looks factual
        if factual_pattern.search(sentence):
            uncited_count += 1
    
    return uncited_count
