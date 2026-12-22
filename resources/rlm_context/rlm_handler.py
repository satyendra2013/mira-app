"""
Client-side handler for communicating with socket-based LM handler.
Provides functions for sending requests to the LM handler socket server.
Also includes SimpleLMHandler for direct (non-socket) LLM calls used by UI.
"""

import socket
from typing import Any

from .socket_handler import LMRequest, LMResponse, socket_send, socket_recv
from .rlm_types import RLMChatCompletion, UsageSummary


def send_lm_request(
    address: tuple[str, int],
    prompt: str | list[dict[str, Any]],
    depth: int = 1,
    model: str | None = None
) -> LMResponse:
    """
    Send a single LM request to the socket handler.
    
    Args:
        address: (host, port) tuple of the LM handler
        prompt: Prompt to send
        depth: Call depth (0=root, 1=recursive)
        model: Optional model name
        
    Returns:
        LMResponse with the result
    """
    request = LMRequest(prompt=prompt, depth=depth, model=model, is_batched=False)
    
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.connect(address)
        socket_send(sock, request.to_dict())
        response_data = socket_recv(sock)
    
    return LMResponse.from_dict(response_data)


def send_lm_request_batched(
    address: tuple[str, int],
    prompts: list[str],
    depth: int = 1,
    model: str | None = None
) -> list[LMResponse]:
    """
    Send a batched LM request to the socket handler.
    
    Args:
        address: (host, port) tuple of the LM handler
        prompts: List of prompts to send
        depth: Call depth (0=root, 1=recursive)
        model: Optional model name
        
    Returns:
        List of LMResponse objects (one per prompt)
    """
    request = LMRequest(
        prompt="",  # Not used for batched
        depth=depth,
        model=model,
        is_batched=True,
        prompts=prompts
    )
    
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.connect(address)
        socket_send(sock, request.to_dict())
        response_data = socket_recv(sock)
    
    response = LMResponse.from_dict(response_data)
    
    # Convert batched response to list of individual responses
    if response.success and response.chat_completions:
        return [LMResponse.success_response(cc) for cc in response.chat_completions]
    else:
        # Return error responses for all prompts
        return [LMResponse.error_response(response.error or "Unknown error")] * len(prompts)
