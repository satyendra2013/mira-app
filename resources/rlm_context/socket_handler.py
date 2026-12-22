"""
Socket-based LM Handler for RLM with subprocess isolation.
Implements ThreadingTCPServer for concurrent LLM requests.
"""

import json
import logging
import struct
import time
from socketserver import StreamRequestHandler, ThreadingTCPServer
from threading import Thread
from typing import Any

from .llm_client import BedrockLLMClient
from .rlm_types import RLMChatCompletion, UsageSummary, ModelUsageSummary


logger = logging.getLogger(__name__)


# Protocol utilities for socket communication
def socket_send(sock, data: dict) -> None:
    """Send JSON data over socket with 4-byte length prefix."""
    json_bytes = json.dumps(data).encode('utf-8')
    length_prefix = struct.pack('>I', len(json_bytes))
    sock.sendall(length_prefix + json_bytes)


def socket_recv(sock) -> dict:
    """Receive JSON data from socket with 4-byte length prefix."""
    length_bytes = sock.recv(4)
    if not length_bytes:
        raise ConnectionError("Socket closed")

    length = struct.unpack('>I', length_bytes)[0]
    # Use bytearray for O(n) in-place extension instead of O(n²) bytes concatenation
    buf = bytearray()

    while len(buf) < length:
        chunk = sock.recv(min(4096, length - len(buf)))
        if not chunk:
            raise ConnectionError("Socket closed during receive")
        buf.extend(chunk)

    return json.loads(buf.decode('utf-8'))


class LMRequest:
    """Request to LM handler."""
    def __init__(
        self,
        prompt: str | list[dict[str, Any]],
        depth: int = 0,
        model: str | None = None,
        is_batched: bool = False,
        prompts: list[str] | None = None
    ):
        self.prompt = prompt
        self.depth = depth
        self.model = model
        self.is_batched = is_batched
        self.prompts = prompts or []
    
    def to_dict(self) -> dict:
        return {
            "prompt": self.prompt,
            "depth": self.depth,
            "model": self.model,
            "is_batched": self.is_batched,
            "prompts": self.prompts
        }
    
    @classmethod
    def from_dict(cls, data: dict) -> "LMRequest":
        return cls(
            prompt=data.get("prompt"),
            depth=data.get("depth", 0),
            model=data.get("model"),
            is_batched=data.get("is_batched", False),
            prompts=data.get("prompts", [])
        )


class LMResponse:
    """Response from LM handler."""
    def __init__(
        self,
        success: bool,
        chat_completion: RLMChatCompletion | None = None,
        chat_completions: list[RLMChatCompletion] | None = None,
        error: str | None = None
    ):
        self.success = success
        self.chat_completion = chat_completion
        self.chat_completions = chat_completions
        self.error = error
    
    def to_dict(self) -> dict:
        result = {"success": self.success}
        if self.chat_completion:
            result["chat_completion"] = self.chat_completion.to_dict()
        if self.chat_completions:
            result["chat_completions"] = [cc.to_dict() for cc in self.chat_completions]
        if self.error:
            result["error"] = self.error
        return result
    
    @classmethod
    def from_dict(cls, data: dict) -> "LMResponse":
        chat_completion = None
        if "chat_completion" in data:
            chat_completion = RLMChatCompletion(
                root_model=data["chat_completion"]["root_model"],
                prompt=data["chat_completion"]["prompt"],
                response=data["chat_completion"]["response"],
                usage_summary=UsageSummary.from_dict(data["chat_completion"]["usage_summary"]),
                execution_time=data["chat_completion"]["execution_time"]
            )
        
        chat_completions = None
        if "chat_completions" in data:
            chat_completions = [
                RLMChatCompletion(
                    root_model=cc["root_model"],
                    prompt=cc["prompt"],
                    response=cc["response"],
                    usage_summary=UsageSummary.from_dict(cc["usage_summary"]),
                    execution_time=cc["execution_time"]
                )
                for cc in data["chat_completions"]
            ]
        
        return cls(
            success=data["success"],
            chat_completion=chat_completion,
            chat_completions=chat_completions,
            error=data.get("error")
        )
    
    @classmethod
    def success_response(cls, chat_completion: RLMChatCompletion) -> "LMResponse":
        return cls(success=True, chat_completion=chat_completion)
    
    @classmethod
    def batched_success_response(cls, chat_completions: list[RLMChatCompletion]) -> "LMResponse":
        return cls(success=True, chat_completions=chat_completions)
    
    @classmethod
    def error_response(cls, error: str) -> "LMResponse":
        return cls(success=False, error=error)


class LMRequestHandler(StreamRequestHandler):
    """Socket handler for LLM completion requests."""
    
    def handle(self):
        try:
            request_data = socket_recv(self.connection)
            
            if not isinstance(request_data, dict):
                response = LMResponse.error_response("Request must be a JSON object")
                socket_send(self.connection, response.to_dict())
                return
            
            request = LMRequest.from_dict(request_data)
            handler: "SocketLMHandler" = self.server.lm_handler  # type: ignore
            
            if request.is_batched:
                # Batched request: process multiple prompts sequentially
                response = self._handle_batched(request, handler)
            elif request.prompt:
                # Single request: process one prompt
                response = self._handle_single(request, handler)
            else:
                response = LMResponse.error_response("Missing 'prompt' or 'prompts' in request.")
            
            socket_send(self.connection, response.to_dict())
        
        except Exception as e:
            logger.error(f"Error handling request: {e}", exc_info=True)
            response = LMResponse.error_response(str(e))
            try:
                socket_send(self.connection, response.to_dict())
            except:
                pass
    
    def _handle_single(self, request: LMRequest, handler: "SocketLMHandler") -> LMResponse:
        """Handle a single prompt request."""
        client = handler.get_client(request.model, request.depth)
        start_time = time.perf_counter()
        
        try:
            content = client.invoke(request.prompt, temperature=handler.temperature, max_tokens=handler.max_tokens)
        except Exception as e:
            return LMResponse.error_response(f"LLM invocation failed: {e}")
        
        end_time = time.perf_counter()
        
        # Track usage
        model_usage = ModelUsageSummary(
            total_calls=1,
            total_input_tokens=getattr(client, '_last_input_tokens', 0),
            total_output_tokens=getattr(client, '_last_output_tokens', 0)
        )
        
        root_model = request.model or client.model_id
        usage_summary = UsageSummary(model_usage_summaries={root_model: model_usage})
        
        chat_completion = RLMChatCompletion(
            root_model=root_model,
            prompt=request.prompt,
            response=content,
            usage_summary=usage_summary,
            execution_time=end_time - start_time
        )
        
        return LMResponse.success_response(chat_completion)
    
    def _handle_batched(self, request: LMRequest, handler: "SocketLMHandler") -> LMResponse:
        """Handle a batched prompts request."""
        client = handler.get_client(request.model, request.depth)
        start_time = time.perf_counter()
        
        results = []
        total_input_tokens = 0
        total_output_tokens = 0
        
        for prompt in request.prompts:
            try:
                content = client.invoke(prompt, temperature=handler.temperature, max_tokens=handler.max_tokens)
                results.append(content)
                total_input_tokens += getattr(client, '_last_input_tokens', 0)
                total_output_tokens += getattr(client, '_last_output_tokens', 0)
            except Exception as e:
                results.append(f"Error: {e}")
        
        end_time = time.perf_counter()
        total_time = end_time - start_time
        
        # Track usage
        model_usage = ModelUsageSummary(
            total_calls=len(request.prompts),
            total_input_tokens=total_input_tokens,
            total_output_tokens=total_output_tokens
        )
        
        root_model = request.model or client.model_id
        usage_summary = UsageSummary(model_usage_summaries={root_model: model_usage})
        
        chat_completions = [
            RLMChatCompletion(
                root_model=root_model,
                prompt=prompt,
                response=content,
                usage_summary=usage_summary,
                execution_time=total_time / len(request.prompts)
            )
            for prompt, content in zip(request.prompts, results)
        ]
        
        return LMResponse.batched_success_response(chat_completions)


class ThreadingLMServer(ThreadingTCPServer):
    """Multi-threaded TCP server for LM requests."""
    daemon_threads = True
    allow_reuse_address = True


class SocketLMHandler:
    """
    Socket-based LM handler with subprocess isolation.
    Uses a multi-threaded socket server for concurrent requests.
    """
    
    def __init__(
        self,
        default_client: BedrockLLMClient,
        temperature: float = 0.7,
        max_tokens: int = 4096,
        host: str = "127.0.0.1",
        port: int = 0,  # auto-assign available port
        other_backend_client: BedrockLLMClient | None = None
    ):
        """
        Initialize socket-based LM handler.
        
        Args:
            default_client: Primary Bedrock client (for depth=0)
            temperature: Sampling temperature
            max_tokens: Max tokens to generate
            host: Server host
            port: Server port (0 = auto-assign)
            other_backend_client: Optional client for recursive calls (depth=1)
        """
        self.default_client = default_client
        self.other_backend_client = other_backend_client
        self.temperature = temperature
        self.max_tokens = max_tokens
        self.host = host
        self._port = port
        self._server: ThreadingLMServer | None = None
        self._thread: Thread | None = None
        
        # Track registered clients
        self.clients: dict[str, BedrockLLMClient] = {}
    
    def get_client(self, model: str | None = None, depth: int = 0) -> BedrockLLMClient:
        """
        Get the appropriate client based on model name or depth.
        
        Args:
            model: Optional model name (if registered)
            depth: Call depth (0=root, 1=recursive)
            
        Returns:
            BedrockLLMClient instance
        """
        # First check if model is registered
        if model and model in self.clients:
            return self.clients[model]
        
        # Route based on depth
        if depth == 1 and self.other_backend_client is not None:
            return self.other_backend_client
        
        return self.default_client
    
    def register_client(self, model_name: str, client: BedrockLLMClient) -> None:
        """Register a client by model name for explicit routing."""
        self.clients[model_name] = client
    
    @property
    def port(self) -> int:
        """Get the actual port (useful when auto-assigned)."""
        if self._server:
            return self._server.server_address[1]
        return self._port
    
    @property
    def address(self) -> tuple[str, int]:
        """Get (host, port) tuple for connecting."""
        return (self.host, self.port)
    
    def start(self) -> tuple[str, int]:
        """Start the socket server in a background thread. Returns (host, port)."""
        if self._server is not None:
            return self.address
        
        self._server = ThreadingLMServer((self.host, self._port), LMRequestHandler)
        self._server.lm_handler = self  # type: ignore
        self._thread = Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        
        logger.info(f"LM Handler started on {self.host}:{self.port}")
        return self.address
    
    def stop(self):
        """Stop the socket server."""
        if self._server:
            logger.info(f"Stopping LM Handler on {self.host}:{self.port}")
            self._server.shutdown()
            self._server = None
            self._thread = None
    
    def completion(self, prompt: str | list[dict[str, Any]], model: str | None = None) -> str:
        """Direct completion call (for main process use)."""
        client = self.get_client(model)
        return client.invoke(prompt, temperature=self.temperature, max_tokens=self.max_tokens)
    
    def get_usage_summary(self) -> UsageSummary:
        """Get the usage summary for all clients."""
        merged = {}

        # Include default client — read accumulated totals, not just the last call
        if hasattr(self.default_client, '_total_input_tokens'):
            merged[self.default_client.model_id] = ModelUsageSummary(
                total_calls=1,
                total_input_tokens=self.default_client._total_input_tokens,
                total_output_tokens=self.default_client._total_output_tokens
            )

        # Include other backend client
        if self.other_backend_client and hasattr(self.other_backend_client, '_total_input_tokens'):
            merged[self.other_backend_client.model_id] = ModelUsageSummary(
                total_calls=1,
                total_input_tokens=self.other_backend_client._total_input_tokens,
                total_output_tokens=self.other_backend_client._total_output_tokens
            )

        return UsageSummary(model_usage_summaries=merged)
    
    def __enter__(self):
        self.start()
        return self
    
    def __exit__(self, exc_type, exc_val, exc_tb):
        self.stop()
        return False
