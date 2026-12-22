"""
Core RLM Context Manager - Implements the Recursive Language Model approach.
"""

import logging
import time
import uuid
from typing import List, Dict, Any, Optional, Callable
from collections import deque

from .models import (
    ContextSegment,
    ContextWindow,
    RLMConfig,
    RLMResponse,
    RecursiveCall,
    SegmentType
)
from .llm_client import BedrockLLMClient
from .context_utils import (
    ContextSegmenter,
    ContextRetriever,
    ContextCompressor,
    ContextAnalyzer
)


logger = logging.getLogger(__name__)


class RLMContextManager:
    """
    Recursive Language Model Context Manager.
    
    Implements the RLM approach for handling arbitrarily long prompts by:
    1. Treating long prompts as external environments
    2. Programmatically examining and decomposing context
    3. Recursively calling the LLM over relevant snippets
    4. Synthesizing results across recursive calls
    """
    
    def __init__(self, config: Optional[RLMConfig] = None):
        """
        Initialize RLM Context Manager.
        
        Args:
            config: Configuration object
        """
        self.config = config or RLMConfig()
        
        # Initialize components
        self.llm_client = BedrockLLMClient(
            region=self.config.aws_region,
            model_id=self.config.model_id
        )
        
        self.segmenter = ContextSegmenter(
            chunk_size=self.config.chunk_size,
            overlap=self.config.chunk_overlap
        )
        
        self.retriever = ContextRetriever(
            strategy=self.config.retrieval_strategy,
            top_k=self.config.top_k_segments,
            threshold=self.config.relevance_threshold
        )
        
        self.compressor = ContextCompressor(self.llm_client)
        self.analyzer = ContextAnalyzer()
        
        # Context storage
        self.context_store: Dict[str, ContextSegment] = {}
        self.context_window = ContextWindow(max_tokens=self.config.max_context_tokens)
        
        # Call tracking
        self.call_history: List[RecursiveCall] = []
        self.current_depth = 0
        
        # Caching
        self.response_cache: Dict[str, Any] = {}
        
        logger.info("RLM Context Manager initialized")
    
    def process(
        self,
        query: str,
        context: Optional[str] = None,
        context_segments: Optional[List[ContextSegment]] = None,
        metadata: Optional[Dict[str, Any]] = None
    ) -> RLMResponse:
        """
        Process a query with optional context using RLM approach.
        
        Args:
            query: User query
            context: Raw context string
            context_segments: Pre-segmented context
            metadata: Additional metadata
            
        Returns:
            RLM response with results and metadata
        """
        start_time = time.time()
        
        logger.info(f"Processing query: {query[:100]}...")
        
        # Segment context if provided
        if context and not context_segments:
            context_segments = self.segmenter.segment(
                content=context,
                segment_type=SegmentType.CONTEXT,
                metadata=metadata
            )
        
        segments = context_segments or []
        
        # Add segments to store
        for segment in segments:
            self.context_store[segment.segment_id] = segment
        
        # Analyze context
        if segments:
            analysis = self.analyzer.analyze(
                query=query,
                segments=segments,
                max_tokens=self.config.target_context_tokens
            )
            logger.info(f"Context analysis: {analysis.total_segments} segments, "
                       f"{analysis.total_tokens} tokens")
        
        # Determine processing strategy
        total_tokens = sum(s.token_count for s in segments)
        
        if total_tokens <= self.config.target_context_tokens:
            # Direct processing - fits in context window
            logger.info("Using direct processing (context fits in window)")
            response = self._direct_process(query, segments)
        elif self.config.enable_recursive_decomposition:
            # Recursive processing - decompose and process
            logger.info("Using recursive processing (context exceeds window)")
            response = self._recursive_process(query, segments)
        else:
            # Fallback to retrieval + compression
            logger.info("Using retrieval + compression (recursion disabled)")
            response = self._retrieval_process(query, segments)
        
        # Calculate metrics
        processing_time = time.time() - start_time
        response.processing_time = processing_time
        
        logger.info(f"Processing complete in {processing_time:.2f}s "
                   f"(depth: {response.recursion_depth}, tokens: {response.total_tokens})")
        
        return response
    
    def _direct_process(
        self,
        query: str,
        segments: List[ContextSegment]
    ) -> RLMResponse:
        """Direct processing when context fits in window"""
        # Build context
        context_text = self._build_context(segments)
        
        # Create prompt
        prompt = self._create_prompt(query, context_text)
        
        # Invoke LLM
        response = self.llm_client.invoke(
            prompt=prompt,
            temperature=self.config.temperature,
            max_tokens=self.config.max_tokens,
            stop_sequences=self.config.stop_sequences
        )
        
        # Calculate cost
        usage = response.get("usage", {})
        input_tokens = usage.get("input_tokens", 0)
        output_tokens = usage.get("output_tokens", 0)
        cost = self.llm_client.calculate_cost(input_tokens, output_tokens)
        
        return RLMResponse(
            content=response["content"],
            used_segments=segments,
            total_tokens=input_tokens + output_tokens,
            recursion_depth=0,
            cost_estimate=cost,
            metadata={"strategy": "direct", "usage": usage}
        )
    
    def _recursive_process(
        self,
        query: str,
        segments: List[ContextSegment],
        depth: int = 0,
        parent_call_id: Optional[str] = None
    ) -> RLMResponse:
        """
        Recursive processing for long context.
        
        This is the core RLM algorithm:
        1. Decompose query into sub-queries if needed
        2. Retrieve relevant segments for each sub-query
        3. Recursively process with reduced context
        4. Synthesize results
        """
        if depth >= self.config.max_recursion_depth:
            logger.warning(f"Max recursion depth reached: {depth}")
            return self._retrieval_process(query, segments)
        
        self.current_depth = depth
        
        # Create recursive call record
        call = RecursiveCall(
            query=query,
            context_segments=segments,
            depth=depth,
            parent_call_id=parent_call_id
        )
        self.call_history.append(call)
        
        # Step 1: Analyze query and decompose if needed
        sub_queries = self._decompose_query(query, segments)
        
        if len(sub_queries) <= 1:
            # No decomposition needed - retrieve and process
            relevant_segments = self.retriever.retrieve(
                query=query,
                segments=segments,
                max_tokens=self.config.target_context_tokens
            )
            
            if sum(s.token_count for s in relevant_segments) <= self.config.target_context_tokens:
                # Can process directly
                response = self._direct_process(query, relevant_segments)
                response.recursion_depth = depth
                call.result = response.content
                return response
            else:
                # Need compression
                compressed = self.compressor.compress(
                    relevant_segments,
                    self.config.target_context_tokens
                )
                response = self._direct_process(query, compressed)
                response.recursion_depth = depth
                call.result = response.content
                return response
        
        # Step 2: Process sub-queries recursively
        logger.info(f"Decomposed into {len(sub_queries)} sub-queries at depth {depth}")
        
        sub_results = []
        total_tokens = 0
        total_cost = 0.0
        used_segments_ids = set()
        
        for i, sub_query in enumerate(sub_queries):
            logger.debug(f"Processing sub-query {i+1}/{len(sub_queries)}: {sub_query[:100]}")
            
            # Retrieve relevant segments for sub-query
            relevant = self.retriever.retrieve(
                query=sub_query,
                segments=segments,
                max_tokens=self.config.target_context_tokens
            )
            
            # Recursive call
            sub_response = self._recursive_process(
                query=sub_query,
                segments=relevant,
                depth=depth + 1,
                parent_call_id=call.call_id
            )
            
            sub_results.append({
                "query": sub_query,
                "response": sub_response.content,
                "metadata": sub_response.metadata
            })
            
            total_tokens += sub_response.total_tokens
            total_cost += sub_response.cost_estimate
            used_segments_ids.update(s.segment_id for s in sub_response.used_segments)
        
        # Step 3: Synthesize results
        logger.info(f"Synthesizing {len(sub_results)} sub-results at depth {depth}")
        synthesized_content = self._synthesize_results(query, sub_results)
        
        # Get used segments
        used_segments = [self.context_store[sid] for sid in used_segments_ids 
                        if sid in self.context_store]
        
        call.result = synthesized_content
        
        return RLMResponse(
            content=synthesized_content,
            used_segments=used_segments,
            total_tokens=total_tokens,
            recursion_depth=depth,
            cost_estimate=total_cost,
            metadata={
                "strategy": "recursive",
                "sub_queries": len(sub_queries),
                "call_id": call.call_id
            }
        )
    
    def _retrieval_process(
        self,
        query: str,
        segments: List[ContextSegment]
    ) -> RLMResponse:
        """Fallback retrieval-based processing"""
        # Retrieve most relevant segments
        relevant = self.retriever.retrieve(
            query=query,
            segments=segments,
            max_tokens=self.config.target_context_tokens
        )
        
        # Compress if needed
        total_tokens = sum(s.token_count for s in relevant)
        if total_tokens > self.config.target_context_tokens:
            relevant = self.compressor.compress(
                relevant,
                self.config.target_context_tokens
            )
        
        return self._direct_process(query, relevant)
    
    def _decompose_query(
        self,
        query: str,
        segments: List[ContextSegment]
    ) -> List[str]:
        """
        Decompose complex query into sub-queries.
        
        Uses the LLM to analyze the query and determine if decomposition is beneficial.
        """
        # Check cache
        cache_key = f"decompose_{hash(query)}"
        if self.config.enable_caching and cache_key in self.response_cache:
            return self.response_cache[cache_key]
        
        decomposition_prompt = f"""Given the following query and available context, analyze if this query should be decomposed into smaller sub-queries for better processing.

Query: {query}

Context summary: {len(segments)} segments available, approximately {sum(s.token_count for s in segments)} tokens

If decomposition would be beneficial, provide a list of 2-5 focused sub-queries that together answer the original query.
If the query is already focused and doesn't need decomposition, respond with "NO_DECOMPOSITION".

Format your response as:
SUB_QUERY_1: <query>
SUB_QUERY_2: <query>
...

Or simply: NO_DECOMPOSITION"""

        try:
            response = self.llm_client.invoke(
                prompt=decomposition_prompt,
                temperature=0.3,
                max_tokens=500
            )
            
            content = response["content"].strip()
            
            if "NO_DECOMPOSITION" in content:
                sub_queries = [query]
            else:
                # Parse sub-queries
                sub_queries = []
                for line in content.split('\n'):
                    if line.strip().startswith("SUB_QUERY_"):
                        parts = line.split(':', 1)
                        if len(parts) == 2:
                            sub_queries.append(parts[1].strip())
                
                if not sub_queries:
                    sub_queries = [query]
            
            # Cache result
            if self.config.enable_caching:
                self.response_cache[cache_key] = sub_queries
            
            return sub_queries
            
        except Exception as e:
            logger.error(f"Query decomposition failed: {e}")
            return [query]
    
    def _synthesize_results(
        self,
        original_query: str,
        sub_results: List[Dict[str, Any]]
    ) -> str:
        """Synthesize results from sub-queries into final answer"""
        if len(sub_results) == 1:
            return sub_results[0]["response"]
        
        synthesis_prompt = f"""Synthesize the following sub-query results into a comprehensive answer to the original query.

Original Query: {original_query}

Sub-Query Results:
"""
        
        for i, result in enumerate(sub_results, 1):
            synthesis_prompt += f"\n{i}. Sub-Query: {result['query']}\n"
            synthesis_prompt += f"   Answer: {result['response']}\n"
        
        synthesis_prompt += "\nProvide a coherent, comprehensive answer that integrates all sub-results:"
        
        try:
            response = self.llm_client.invoke(
                prompt=synthesis_prompt,
                temperature=0.5,
                max_tokens=self.config.max_tokens
            )
            
            return response["content"]
            
        except Exception as e:
            logger.error(f"Result synthesis failed: {e}")
            # Fallback: concatenate results
            return "\n\n".join(r["response"] for r in sub_results)
    
    def _build_context(self, segments: List[ContextSegment]) -> str:
        """Build context string from segments"""
        context_parts = []
        
        for i, segment in enumerate(segments, 1):
            header = f"--- Context Segment {i} ({segment.segment_type.value}) ---"
            context_parts.append(f"{header}\n{segment.content}\n")
        
        return "\n".join(context_parts)
    
    def _create_prompt(self, query: str, context: str) -> str:
        """Create the final prompt for LLM"""
        if context:
            return f"""Using the following context, answer the query.

Context:
{context}

Query: {query}

Answer:"""
        else:
            return query
    
    def add_context(
        self,
        content: str,
        segment_type: SegmentType = SegmentType.CONTEXT,
        metadata: Optional[Dict[str, Any]] = None
    ) -> List[str]:
        """
        Add context to the manager.
        
        Args:
            content: Context content
            segment_type: Type of context
            metadata: Additional metadata
            
        Returns:
            List of segment IDs
        """
        segments = self.segmenter.segment(content, segment_type, metadata)
        
        segment_ids = []
        for segment in segments:
            self.context_store[segment.segment_id] = segment
            segment_ids.append(segment.segment_id)
        
        logger.info(f"Added {len(segments)} context segments")
        return segment_ids
    
    def remove_context(self, segment_ids: List[str]) -> int:
        """
        Remove context segments.
        
        Args:
            segment_ids: Segment IDs to remove
            
        Returns:
            Number of segments removed
        """
        removed = 0
        for sid in segment_ids:
            if sid in self.context_store:
                del self.context_store[sid]
                removed += 1
        
        logger.info(f"Removed {removed} context segments")
        return removed
    
    def clear_context(self):
        """Clear all context"""
        self.context_store.clear()
        self.context_window.clear()
        logger.info("Cleared all context")
    
    def get_statistics(self) -> Dict[str, Any]:
        """Get usage statistics"""
        total_segments = len(self.context_store)
        total_tokens = sum(s.token_count for s in self.context_store.values())
        total_calls = len(self.call_history)
        
        return {
            "total_segments": total_segments,
            "total_tokens": total_tokens,
            "total_calls": total_calls,
            "max_depth_reached": max((c.depth for c in self.call_history), default=0),
            "context_utilization": self.context_window.get_utilization()
        }
