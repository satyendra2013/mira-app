"""
Adapter interfaces for integrating RLM Context Manager with agentic AI systems.
"""

from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional, Callable
import logging

from .core import RLMContextManager
from .models import RLMConfig, ContextSegment, SegmentType, RLMResponse


logger = logging.getLogger(__name__)


class BaseAgentAdapter(ABC):
    """Base adapter for integrating with agentic AI systems"""
    
    def __init__(self, config: Optional[RLMConfig] = None):
        """
        Initialize adapter.
        
        Args:
            config: RLM configuration
        """
        self.rlm_manager = RLMContextManager(config)
        self.config = config or RLMConfig()
    
    @abstractmethod
    def process_message(
        self,
        message: str,
        context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """
        Process a message from the agent.
        
        Args:
            message: Input message
            context: Additional context
            
        Returns:
            Processed response
        """
        pass
    
    @abstractmethod
    def add_tool_output(
        self,
        tool_name: str,
        tool_output: str,
        metadata: Optional[Dict[str, Any]] = None
    ):
        """
        Add tool output to context.
        
        Args:
            tool_name: Name of the tool
            tool_output: Tool output
            metadata: Additional metadata
        """
        pass
    
    def get_context_summary(self) -> Dict[str, Any]:
        """Get summary of current context"""
        return self.rlm_manager.get_statistics()


class LangGraphAdapter(BaseAgentAdapter):
    """
    Adapter for LangGraph agents.
    
    Integrates RLM context management into LangGraph workflows,
    automatically managing conversation history and tool outputs.
    """
    
    def __init__(
        self,
        config: Optional[RLMConfig] = None,
        auto_compress: bool = True
    ):
        """
        Initialize LangGraph adapter.
        
        Args:
            config: RLM configuration
            auto_compress: Automatically compress context when needed
        """
        super().__init__(config)
        self.auto_compress = auto_compress
        self.conversation_history: List[Dict[str, str]] = []
        self.tool_outputs: List[Dict[str, Any]] = []
    
    def process_message(
        self,
        message: str,
        context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """
        Process message with LangGraph-compatible output.
        
        Args:
            message: User message
            context: LangGraph state context
            
        Returns:
            Response with content and metadata
        """
        # Add message to conversation history
        self.conversation_history.append({
            "role": "user",
            "content": message
        })
        
        # Build context from conversation and tools
        context_text = self._build_langgraph_context(context)
        
        # Process with RLM
        response = self.rlm_manager.process(
            query=message,
            context=context_text
        )
        
        # Add response to history
        self.conversation_history.append({
            "role": "assistant",
            "content": response.content
        })
        
        return {
            "content": response.content,
            "metadata": {
                "tokens_used": response.total_tokens,
                "recursion_depth": response.recursion_depth,
                "cost": response.cost_estimate,
                "processing_time": response.processing_time,
                "segments_used": len(response.used_segments)
            }
        }
    
    def add_tool_output(
        self,
        tool_name: str,
        tool_output: str,
        metadata: Optional[Dict[str, Any]] = None
    ):
        """Add tool output to context"""
        self.tool_outputs.append({
            "tool": tool_name,
            "output": tool_output,
            "metadata": metadata or {}
        })
        
        # Add to RLM context
        self.rlm_manager.add_context(
            content=f"Tool: {tool_name}\nOutput: {tool_output}",
            segment_type=SegmentType.TOOL_OUTPUT,
            metadata={"tool_name": tool_name, **(metadata or {})}
        )
        
        logger.info(f"Added tool output from {tool_name}")
    
    def _build_langgraph_context(
        self,
        state_context: Optional[Dict[str, Any]]
    ) -> str:
        """Build context from LangGraph state"""
        context_parts = []
        
        # Add conversation history
        if self.conversation_history:
            history_text = "\n".join([
                f"{msg['role'].upper()}: {msg['content']}"
                for msg in self.conversation_history[-10:]  # Last 10 messages
            ])
            context_parts.append(f"=== Conversation History ===\n{history_text}")
        
        # Add tool outputs
        if self.tool_outputs:
            tools_text = "\n".join([
                f"Tool: {t['tool']}\nOutput: {t['output']}\n"
                for t in self.tool_outputs[-5:]  # Last 5 tool outputs
            ])
            context_parts.append(f"=== Tool Outputs ===\n{tools_text}")
        
        # Add state context
        if state_context:
            state_text = "\n".join([
                f"{k}: {v}"
                for k, v in state_context.items()
                if isinstance(v, (str, int, float, bool))
            ])
            if state_text:
                context_parts.append(f"=== State Variables ===\n{state_text}")
        
        return "\n\n".join(context_parts)
    
    def create_node_wrapper(
        self,
        node_func: Callable
    ) -> Callable:
        """
        Wrap a LangGraph node function with RLM context management.
        
        Args:
            node_func: Original node function
            
        Returns:
            Wrapped function with context management
        """
        def wrapped_node(state: Dict[str, Any]) -> Dict[str, Any]:
            """Wrapped node with context management"""
            # Extract message from state
            messages = state.get("messages", [])
            if messages:
                last_message = messages[-1].content if hasattr(messages[-1], 'content') else str(messages[-1])
                
                # Process with RLM
                response = self.process_message(last_message, state)
                
                # Update state
                state["rlm_response"] = response
                state["rlm_metadata"] = response["metadata"]
            
            # Call original node
            result = node_func(state)
            
            return result
        
        return wrapped_node
    
    def clear_history(self, keep_last_n: int = 0):
        """
        Clear conversation history.
        
        Args:
            keep_last_n: Number of recent messages to keep
        """
        if keep_last_n > 0:
            self.conversation_history = self.conversation_history[-keep_last_n:]
        else:
            self.conversation_history.clear()
        
        logger.info(f"Cleared conversation history (kept {keep_last_n} messages)")


class CrewAIAdapter(BaseAgentAdapter):
    """Adapter for CrewAI agents"""
    
    def __init__(self, config: Optional[RLMConfig] = None):
        super().__init__(config)
        self.agent_outputs: Dict[str, List[str]] = {}
    
    def process_message(
        self,
        message: str,
        context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """Process message for CrewAI agent"""
        agent_id = context.get("agent_id", "default") if context else "default"
        
        # Build context from agent outputs
        context_text = self._build_crew_context()
        
        # Process with RLM
        response = self.rlm_manager.process(
            query=message,
            context=context_text
        )
        
        # Store agent output
        if agent_id not in self.agent_outputs:
            self.agent_outputs[agent_id] = []
        self.agent_outputs[agent_id].append(response.content)
        
        return {
            "output": response.content,
            "agent_id": agent_id,
            "metadata": {
                "tokens": response.total_tokens,
                "cost": response.cost_estimate
            }
        }
    
    def add_tool_output(
        self,
        tool_name: str,
        tool_output: str,
        metadata: Optional[Dict[str, Any]] = None
    ):
        """Add tool output for CrewAI"""
        self.rlm_manager.add_context(
            content=f"[{tool_name}] {tool_output}",
            segment_type=SegmentType.TOOL_OUTPUT,
            metadata={"tool": tool_name, **(metadata or {})}
        )
    
    def _build_crew_context(self) -> str:
        """Build context from crew agent outputs"""
        context_parts = []
        
        for agent_id, outputs in self.agent_outputs.items():
            agent_context = f"=== Agent: {agent_id} ===\n"
            agent_context += "\n".join(outputs[-3:])  # Last 3 outputs
            context_parts.append(agent_context)
        
        return "\n\n".join(context_parts)


class AutoGenAdapter(BaseAgentAdapter):
    """Adapter for Microsoft AutoGen"""
    
    def __init__(self, config: Optional[RLMConfig] = None):
        super().__init__(config)
        self.agent_messages: Dict[str, List[Dict]] = {}
    
    def process_message(
        self,
        message: str,
        context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """Process message for AutoGen"""
        sender = context.get("sender", "user") if context else "user"
        recipient = context.get("recipient", "assistant") if context else "assistant"
        
        # Track message
        if recipient not in self.agent_messages:
            self.agent_messages[recipient] = []
        
        self.agent_messages[recipient].append({
            "sender": sender,
            "content": message
        })
        
        # Build context
        context_text = self._build_autogen_context(recipient)
        
        # Process
        response = self.rlm_manager.process(
            query=message,
            context=context_text
        )
        
        return {
            "content": response.content,
            "sender": recipient,
            "metadata": response.metadata
        }
    
    def add_tool_output(
        self,
        tool_name: str,
        tool_output: str,
        metadata: Optional[Dict[str, Any]] = None
    ):
        """Add tool output for AutoGen"""
        self.rlm_manager.add_context(
            content=tool_output,
            segment_type=SegmentType.TOOL_OUTPUT,
            metadata={"function": tool_name, **(metadata or {})}
        )
    
    def _build_autogen_context(self, agent_name: str) -> str:
        """Build context for AutoGen agent"""
        messages = self.agent_messages.get(agent_name, [])
        
        context = "\n".join([
            f"[{msg['sender']}] {msg['content']}"
            for msg in messages[-10:]
        ])
        
        return context


class GenericAgentAdapter(BaseAgentAdapter):
    """Generic adapter for any agentic system"""
    
    def __init__(self, config: Optional[RLMConfig] = None):
        super().__init__(config)
        self.message_buffer: List[Dict[str, str]] = []
    
    def process_message(
        self,
        message: str,
        context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """Generic message processing"""
        # Add to buffer
        self.message_buffer.append({
            "message": message,
            "timestamp": str(context.get("timestamp", "")) if context else ""
        })
        
        # Build context from buffer
        context_text = "\n".join([
            msg["message"]
            for msg in self.message_buffer[-20:]
        ])
        
        # Process
        response = self.rlm_manager.process(
            query=message,
            context=context_text
        )
        
        return {
            "response": response.content,
            "metadata": {
                "tokens": response.total_tokens,
                "segments": len(response.used_segments),
                "depth": response.recursion_depth
            }
        }
    
    def add_tool_output(
        self,
        tool_name: str,
        tool_output: str,
        metadata: Optional[Dict[str, Any]] = None
    ):
        """Generic tool output handling"""
        self.rlm_manager.add_context(
            content=f"{tool_name}: {tool_output}",
            segment_type=SegmentType.TOOL_OUTPUT,
            metadata=metadata
        )
