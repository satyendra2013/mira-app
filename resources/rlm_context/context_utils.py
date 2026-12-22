"""
Context segmentation and retrieval utilities for RLM.
"""

import re
import uuid
import logging
from typing import List, Dict, Any, Optional, Tuple
from collections import defaultdict
import numpy as np

from .models import (
    ContextSegment,
    SegmentType,
    RetrievalStrategy,
    ContextWindow,
    ContextAnalysis
)


logger = logging.getLogger(__name__)


class ContextSegmenter:
    """Intelligently segment long context into manageable chunks"""
    
    def __init__(self, chunk_size: int = 4000, overlap: int = 200):
        """
        Initialize segmenter.
        
        Args:
            chunk_size: Target tokens per chunk
            overlap: Overlap tokens between chunks
        """
        self.chunk_size = chunk_size
        self.overlap = overlap
    
    def segment(
        self,
        content: str,
        segment_type: SegmentType = SegmentType.CONTEXT,
        metadata: Optional[Dict[str, Any]] = None
    ) -> List[ContextSegment]:
        """
        Segment content into chunks.
        
        Args:
            content: Content to segment
            segment_type: Type of content
            metadata: Additional metadata
            
        Returns:
            List of context segments
        """
        if not content:
            return []
        
        # Use intelligent segmentation based on content type
        if segment_type == SegmentType.CODE:
            return self._segment_code(content, metadata)
        elif segment_type == SegmentType.DOCUMENT:
            return self._segment_document(content, metadata)
        else:
            return self._segment_generic(content, segment_type, metadata)
    
    def _segment_generic(
        self,
        content: str,
        segment_type: SegmentType,
        metadata: Optional[Dict[str, Any]]
    ) -> List[ContextSegment]:
        """Generic text segmentation"""
        # Split into sentences first
        sentences = re.split(r'(?<=[.!?])\s+', content)
        
        segments = []
        current_chunk = []
        current_tokens = 0
        
        for sentence in sentences:
            sentence_tokens = len(sentence) // 4  # Rough estimate
            
            if current_tokens + sentence_tokens > self.chunk_size and current_chunk:
                # Create segment from current chunk
                chunk_text = ' '.join(current_chunk)
                segment = ContextSegment(
                    content=chunk_text,
                    segment_id=str(uuid.uuid4()),
                    segment_type=segment_type,
                    metadata=metadata or {},
                    token_count=current_tokens
                )
                segments.append(segment)
                
                # Start new chunk with overlap
                overlap_sentences = current_chunk[-2:] if len(current_chunk) > 1 else current_chunk
                current_chunk = overlap_sentences + [sentence]
                current_tokens = sum(len(s) // 4 for s in current_chunk)
            else:
                current_chunk.append(sentence)
                current_tokens += sentence_tokens
        
        # Add final chunk
        if current_chunk:
            chunk_text = ' '.join(current_chunk)
            segment = ContextSegment(
                content=chunk_text,
                segment_id=str(uuid.uuid4()),
                segment_type=segment_type,
                metadata=metadata or {},
                token_count=current_tokens
            )
            segments.append(segment)
        
        logger.info(f"Segmented content into {len(segments)} chunks")
        return segments
    
    def _segment_code(
        self,
        content: str,
        metadata: Optional[Dict[str, Any]]
    ) -> List[ContextSegment]:
        """Segment code by functions/classes"""
        # Simple function-based segmentation
        # In production, use AST parsing for better results
        segments = []
        
        # Split by function definitions
        pattern = r'((?:def|class|function|const|let|var)\s+\w+[^{]*[{:])'
        parts = re.split(pattern, content)
        
        current_chunk = ""
        for part in parts:
            if len(current_chunk) // 4 + len(part) // 4 > self.chunk_size:
                if current_chunk:
                    segment = ContextSegment(
                        content=current_chunk,
                        segment_id=str(uuid.uuid4()),
                        segment_type=SegmentType.CODE,
                        metadata=metadata or {}
                    )
                    segments.append(segment)
                current_chunk = part
            else:
                current_chunk += part
        
        if current_chunk:
            segment = ContextSegment(
                content=current_chunk,
                segment_id=str(uuid.uuid4()),
                segment_type=SegmentType.CODE,
                metadata=metadata or {}
            )
            segments.append(segment)
        
        return segments if segments else self._segment_generic(content, SegmentType.CODE, metadata)
    
    def _segment_document(
        self,
        content: str,
        metadata: Optional[Dict[str, Any]]
    ) -> List[ContextSegment]:
        """Segment documents by sections/paragraphs"""
        # Split by double newlines (paragraphs)
        paragraphs = re.split(r'\n\s*\n', content)
        
        segments = []
        current_chunk = []
        current_tokens = 0
        
        for para in paragraphs:
            para_tokens = len(para) // 4
            
            if current_tokens + para_tokens > self.chunk_size and current_chunk:
                chunk_text = '\n\n'.join(current_chunk)
                segment = ContextSegment(
                    content=chunk_text,
                    segment_id=str(uuid.uuid4()),
                    segment_type=SegmentType.DOCUMENT,
                    metadata=metadata or {},
                    token_count=current_tokens
                )
                segments.append(segment)
                current_chunk = [para]
                current_tokens = para_tokens
            else:
                current_chunk.append(para)
                current_tokens += para_tokens
        
        if current_chunk:
            chunk_text = '\n\n'.join(current_chunk)
            segment = ContextSegment(
                content=chunk_text,
                segment_id=str(uuid.uuid4()),
                segment_type=SegmentType.DOCUMENT,
                metadata=metadata or {},
                token_count=current_tokens
            )
            segments.append(segment)
        
        return segments


class ContextRetriever:
    """Retrieve relevant context segments based on query"""
    
    def __init__(
        self,
        strategy: RetrievalStrategy = RetrievalStrategy.HYBRID,
        top_k: int = 5,
        threshold: float = 0.5
    ):
        """
        Initialize retriever.
        
        Args:
            strategy: Retrieval strategy
            top_k: Number of top segments to retrieve
            threshold: Minimum relevance threshold
        """
        self.strategy = strategy
        self.top_k = top_k
        self.threshold = threshold
    
    def retrieve(
        self,
        query: str,
        segments: List[ContextSegment],
        max_tokens: Optional[int] = None
    ) -> List[ContextSegment]:
        """
        Retrieve relevant segments.
        
        Args:
            query: Query text
            segments: Available segments
            max_tokens: Maximum tokens to retrieve
            
        Returns:
            Relevant segments sorted by relevance
        """
        if not segments:
            return []
        
        # Score segments
        scored_segments = []
        for segment in segments:
            score = self._calculate_relevance(query, segment)
            segment.relevance_score = score
            if score >= self.threshold:
                scored_segments.append(segment)
        
        # Sort by relevance
        scored_segments.sort(key=lambda x: x.relevance_score, reverse=True)
        
        # Select top-k with token limit
        selected = []
        total_tokens = 0
        
        for segment in scored_segments[:self.top_k]:
            if max_tokens and total_tokens + segment.token_count > max_tokens:
                break
            selected.append(segment)
            total_tokens += segment.token_count
        
        logger.info(f"Retrieved {len(selected)} relevant segments ({total_tokens} tokens)")
        return selected
    
    def _calculate_relevance(self, query: str, segment: ContextSegment) -> float:
        """Calculate relevance score between query and segment"""
        if self.strategy == RetrievalStrategy.KEYWORD:
            return self._keyword_score(query, segment.content)
        elif self.strategy == RetrievalStrategy.SEMANTIC:
            return self._semantic_score(query, segment)
        elif self.strategy == RetrievalStrategy.HYBRID:
            keyword_score = self._keyword_score(query, segment.content)
            semantic_score = self._semantic_score(query, segment)
            return 0.3 * keyword_score + 0.7 * semantic_score
        elif self.strategy == RetrievalStrategy.RECENCY:
            return self._recency_score(segment)
        
        return 0.0
    
    def _keyword_score(self, query: str, content: str) -> float:
        """Calculate keyword-based relevance"""
        query_terms = set(query.lower().split())
        content_terms = set(content.lower().split())
        
        if not query_terms:
            return 0.0
        
        # Jaccard similarity
        intersection = query_terms & content_terms
        union = query_terms | content_terms
        
        return len(intersection) / len(union) if union else 0.0
    
    def _semantic_score(self, query: str, segment: ContextSegment) -> float:
        """Calculate semantic similarity"""
        # Placeholder for semantic similarity
        # In production, use embeddings (e.g., from Bedrock Titan Embeddings)
        
        if segment.embedding is not None:
            # Use stored embeddings
            # query_embedding = self._get_embedding(query)
            # return cosine_similarity(query_embedding, segment.embedding)
            pass
        
        # Fallback to keyword-based
        return self._keyword_score(query, segment.content)
    
    def _recency_score(self, segment: ContextSegment) -> float:
        """Score based on recency"""
        # Use timestamp from metadata if available
        timestamp = segment.metadata.get('timestamp', 0)
        # Normalize to 0-1 range
        # In production, implement proper time-based decay
        return 0.5


class ContextCompressor:
    """Compress context to fit within token limits"""
    
    def __init__(self, llm_client):
        """
        Initialize compressor.
        
        Args:
            llm_client: LLM client for summarization
        """
        self.llm_client = llm_client
    
    def compress(
        self,
        segments: List[ContextSegment],
        target_tokens: int,
        preserve_query_context: bool = True
    ) -> List[ContextSegment]:
        """
        Compress segments to fit target token count.
        
        Args:
            segments: Segments to compress
            target_tokens: Target token count
            preserve_query_context: Whether to preserve query-relevant context
            
        Returns:
            Compressed segments
        """
        current_tokens = sum(s.token_count for s in segments)
        
        if current_tokens <= target_tokens:
            return segments
        
        logger.info(f"Compressing {current_tokens} tokens to {target_tokens}")
        
        # Sort by relevance
        sorted_segments = sorted(segments, key=lambda x: x.relevance_score, reverse=True)
        
        # Select segments to keep
        compressed = []
        total_tokens = 0
        
        for segment in sorted_segments:
            if total_tokens + segment.token_count <= target_tokens:
                compressed.append(segment)
                total_tokens += segment.token_count
            elif preserve_query_context and segment.relevance_score > 0.7:
                # Summarize high-relevance segment
                summarized = self._summarize_segment(segment, max_tokens=segment.token_count // 2)
                if total_tokens + summarized.token_count <= target_tokens:
                    compressed.append(summarized)
                    total_tokens += summarized.token_count
        
        logger.info(f"Compressed to {len(compressed)} segments ({total_tokens} tokens)")
        return compressed
    
    def _summarize_segment(self, segment: ContextSegment, max_tokens: int) -> ContextSegment:
        """Summarize a segment using LLM"""
        try:
            prompt = f"""Summarize the following content concisely while preserving key information:

{segment.content}

Provide a summary in approximately {max_tokens} tokens."""

            response = self.llm_client.invoke(
                prompt=prompt,
                temperature=0.3,
                max_tokens=max_tokens
            )
            
            summarized_content = response["content"]
            
            return ContextSegment(
                content=summarized_content,
                segment_id=f"{segment.segment_id}_summary",
                segment_type=segment.segment_type,
                relevance_score=segment.relevance_score,
                metadata={**segment.metadata, "compressed": True},
                parent_id=segment.segment_id
            )
            
        except Exception as e:
            logger.error(f"Summarization failed: {e}")
            return segment


class ContextAnalyzer:
    """Analyze and optimize context usage"""
    
    def analyze(
        self,
        query: str,
        segments: List[ContextSegment],
        max_tokens: int
    ) -> ContextAnalysis:
        """
        Analyze context for optimization opportunities.
        
        Args:
            query: Query text
            segments: Context segments
            max_tokens: Maximum allowed tokens
            
        Returns:
            Context analysis results
        """
        total_tokens = sum(s.token_count for s in segments)
        
        # Classify segments by relevance
        relevant = [s for s in segments if s.relevance_score >= 0.5]
        irrelevant = [s for s in segments if s.relevance_score < 0.5]
        
        # Calculate compression ratio
        relevant_tokens = sum(s.token_count for s in relevant)
        compression_ratio = relevant_tokens / total_tokens if total_tokens > 0 else 0
        
        # Generate recommendations
        recommendations = []
        
        if total_tokens > max_tokens:
            recommendations.append(f"Context exceeds limit by {total_tokens - max_tokens} tokens")
            recommendations.append("Consider compression or removing low-relevance segments")
        
        if len(irrelevant) > len(relevant):
            recommendations.append("Many segments have low relevance - refine retrieval")
        
        if compression_ratio < 0.5:
            recommendations.append("High compression potential - consider summarization")
        
        return ContextAnalysis(
            total_segments=len(segments),
            total_tokens=total_tokens,
            relevant_segments=relevant,
            irrelevant_segments=irrelevant,
            compression_ratio=compression_ratio,
            recommendations=recommendations
        )
