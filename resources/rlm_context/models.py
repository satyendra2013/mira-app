"""
Data models and schemas for RLM context management.
"""

from dataclasses import dataclass, field
from typing import List, Dict, Any, Optional
from enum import Enum


class SegmentType(Enum):
    """Types of context segments"""
    QUERY = "query"
    CONTEXT = "context"
    TOOL_OUTPUT = "tool_output"
    CONVERSATION = "conversation"
    DOCUMENT = "document"
    CODE = "code"


class RetrievalStrategy(Enum):
    """Strategies for context retrieval"""
    SEMANTIC = "semantic"
    KEYWORD = "keyword"
    HYBRID = "hybrid"
    RECENCY = "recency"


@dataclass
class ContextSegment:
    """A segment of context that can be processed by RLM"""
    content: str
    segment_id: str
    segment_type: SegmentType
    relevance_score: float = 0.0
    metadata: Dict[str, Any] = field(default_factory=dict)
    parent_id: Optional[str] = None
    children_ids: List[str] = field(default_factory=list)
    token_count: int = 0
    embedding: Optional[List[float]] = None
    
    def __post_init__(self):
        """Calculate token count if not provided"""
        if self.token_count == 0:
            # Rough estimation: 1 token ≈ 4 characters
            self.token_count = len(self.content) // 4


@dataclass
class RLMConfig:
    """Configuration for RLM context manager"""
    # AWS Bedrock settings
    aws_region: str = "us-east-1"
    model_id: str = "anthropic.claude-3-5-sonnet-20241022-v2:0"
    
    # Context window settings
    max_context_tokens: int = 200000  # Claude 3.5 Sonnet context window
    target_context_tokens: int = 150000  # Leave headroom
    chunk_size: int = 4000  # Tokens per chunk
    chunk_overlap: int = 200  # Overlap between chunks
    
    # Retrieval settings
    retrieval_strategy: RetrievalStrategy = RetrievalStrategy.HYBRID
    top_k_segments: int = 5
    relevance_threshold: float = 0.5
    
    # Recursive processing settings
    max_recursion_depth: int = 3
    enable_recursive_decomposition: bool = True
    enable_self_reflection: bool = True
    
    # Optimization settings
    enable_caching: bool = True
    cache_ttl: int = 3600  # seconds
    enable_compression: bool = True
    compression_threshold: float = 0.7  # Compress if context > 70% of max
    
    # LLM settings
    temperature: float = 0.7
    max_tokens: int = 4096
    stop_sequences: List[str] = field(default_factory=list)
    
    # Logging and debugging
    verbose: bool = False
    log_level: str = "INFO"


@dataclass
class RLMResponse:
    """Response from RLM processing"""
    content: str
    used_segments: List[ContextSegment]
    total_tokens: int
    recursion_depth: int
    metadata: Dict[str, Any] = field(default_factory=dict)
    cost_estimate: float = 0.0
    processing_time: float = 0.0


@dataclass
class RecursiveCall:
    """Represents a recursive call in the RLM processing"""
    query: str
    context_segments: List[ContextSegment]
    depth: int
    parent_call_id: Optional[str] = None
    call_id: str = ""
    result: Optional[str] = None
    
    def __post_init__(self):
        """Generate call ID if not provided"""
        if not self.call_id:
            import uuid
            self.call_id = str(uuid.uuid4())


@dataclass
class ContextWindow:
    """Manages the current context window state"""
    segments: List[ContextSegment] = field(default_factory=list)
    total_tokens: int = 0
    max_tokens: int = 200000
    
    def add_segment(self, segment: ContextSegment) -> bool:
        """Add a segment if it fits in the window"""
        if self.total_tokens + segment.token_count <= self.max_tokens:
            self.segments.append(segment)
            self.total_tokens += segment.token_count
            return True
        return False
    
    def remove_segment(self, segment_id: str) -> bool:
        """Remove a segment from the window"""
        for i, seg in enumerate(self.segments):
            if seg.segment_id == segment_id:
                self.total_tokens -= seg.token_count
                del self.segments[i]
                return True
        return False
    
    def clear(self):
        """Clear the context window"""
        self.segments.clear()
        self.total_tokens = 0
    
    def get_utilization(self) -> float:
        """Get context window utilization percentage"""
        return (self.total_tokens / self.max_tokens) * 100


@dataclass
class ContextAnalysis:
    """Analysis results for context optimization"""
    total_segments: int
    total_tokens: int
    relevant_segments: List[ContextSegment]
    irrelevant_segments: List[ContextSegment]
    compression_ratio: float
    recommendations: List[str] = field(default_factory=list)
