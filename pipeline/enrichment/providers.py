from __future__ import annotations

import importlib.util
import json
import logging
import os
import pathlib
from typing import Any

import requests

from .errors import (
    MissingProfileDataError,
    NoEmailFoundError,
    NonRetryableProviderError,
    QuotaExceededError,
    RateLimitError,
    RetryableProviderError,
)
from .models import EnrichmentContact, ProviderLookupResult
from .rate_limit import ProviderRateLimiter
from ..core.sentry_config import build_pipeline_tags, capture_exception_with_context

logger = logging.getLogger(__name__)

_ANTIGRAVITY_AUTH_MARKERS = (
    "verify your email",
    "authentication failed",
    "unauthorized",
    "forbidden",
    "invalid api key",
    "invalid token",
    "invalid credentials",
    "account verification",
    "email verification",
    "access denied",
)

_ANTIGRAVITY_TRANSIENT_MARKERS = (
    "rate limit",
    "temporarily unavailable",
    "timed out",
    "timeout",
    "connection reset",
    "connection aborted",
    "connection refused",
    "service unavailable",
    "bad gateway",
    "gateway timeout",
    "too many requests",
    "429",
    "500",
    "502",
    "503",
    "504",
)


def _workspace_root() -> pathlib.Path:
    return pathlib.Path(__file__).resolve().parents[2]


def _is_antigravity_auth_error(message: str) -> bool:
    lowered = (message or "").lower()
    return any(marker in lowered for marker in _ANTIGRAVITY_AUTH_MARKERS)


def _is_antigravity_transient_error(message: str) -> bool:
    lowered = (message or "").lower()
    return any(marker in lowered for marker in _ANTIGRAVITY_TRANSIENT_MARKERS)


def _raise_for_http_error(provider: str, response: requests.Response, payload: Any) -> None:
    status_code = int(response.status_code)
    message = ""
    if isinstance(payload, dict):
        message = str(payload.get("message") or payload.get("error") or payload.get("detail") or "")
    if not message:
        message = response.text.strip()
    lowered = message.lower()
    if status_code in {408, 425, 429, 500, 502, 503, 504}:
        if status_code == 429:
            raise RateLimitError(message or f"{provider} rate limit exceeded.", provider=provider)
        raise RetryableProviderError(message or f"{provider} temporary HTTP error {status_code}.", provider=provider)
    if "quota" in lowered or "credit" in lowered or "rate limit" in lowered:
        raise QuotaExceededError(message or f"{provider} quota exhausted.", provider=provider)
    if status_code in {400, 401, 403, 404, 422}:
        raise NonRetryableProviderError(message or f"{provider} rejected the request.", provider=provider)
    raise RetryableProviderError(message or f"{provider} request failed.", provider=provider)


def _capture_provider_exception(
    provider: str,
    error: BaseException,
    *,
    contact: EnrichmentContact,
    extra: dict[str, object] | None = None,
) -> None:
    logger.exception(
        "Provider request failed. provider=%s recruiter=%s company=%s",
        provider,
        contact.hr_name,
        contact.company_name,
    )
    payload = {
        "recruiter_name": contact.hr_name,
        "company_name": contact.company_name,
        "position": contact.position,
        "job_link": contact.job_link,
        "profile_link": contact.hr_profile_link,
        **(extra or {}),
    }
    capture_exception_with_context(
        error,
        message="provider request failed",
        tags=build_pipeline_tags(provider=provider, stage="antigravity"),
        extras=payload,
    )


class ProviderClient:
    provider_name = "provider"

    def lookup(self, contact: EnrichmentContact, limiter: ProviderRateLimiter) -> ProviderLookupResult:
        raise NotImplementedError


class AntigravityClient(ProviderClient):
    provider_name = "antigravity"

    def __init__(self, api_key: str, base_url: str | None = None, timeout_seconds: int = 30) -> None:
        self.api_key = api_key.strip()
        self.base_url = (base_url or "https://api.antigravity.io/v1").rstrip("/")
        self.timeout_seconds = max(1, int(timeout_seconds))
        self.session = requests.Session()

    @property
    def is_usable(self) -> bool:
        return bool(self.api_key)

    def lookup(self, contact: EnrichmentContact, limiter: ProviderRateLimiter) -> ProviderLookupResult:
        if not self.api_key:
            raise MissingProfileDataError("Antigravity API key is not configured.", provider=self.provider_name)
        if not contact.hr_profile_link and not (contact.hr_name and contact.company_name):
            raise MissingProfileDataError(
                "Antigravity lookup requires recruiter LinkedIn URL or recruiter name plus company name.",
                provider=self.provider_name,
            )
        
        payload = {
            "linkedin_url": contact.hr_profile_link,
            "name": contact.hr_name,
            "company": contact.company_name,
            "domain": contact.company_domain
        }

        try:
            response = self.session.post(
                f"{self.base_url}/enrich",
                headers={"Authorization": f"Bearer {self.api_key}"},
                json=payload,
                timeout=self.timeout_seconds,
            )
        except requests.Timeout as error:
            _capture_provider_exception(self.provider_name, error, contact=contact)
            raise RetryableProviderError(f"Antigravity timeout: {error}", provider=self.provider_name) from error
        except requests.ConnectionError as error:
            _capture_provider_exception(self.provider_name, error, contact=contact)
            raise RetryableProviderError(f"Antigravity connection error: {error}", provider=self.provider_name) from error
        except requests.RequestException as error:
            _capture_provider_exception(self.provider_name, error, contact=contact)
            raise RetryableProviderError(f"Antigravity request error: {error}", provider=self.provider_name) from error
        
        try:
            body = response.json()
        except ValueError:
            body = {"message": response.text}
            
        if not response.ok:
            message = str(body.get("message") or body.get("error") or response.text).strip()
            if _is_antigravity_auth_error(message):
                raise NonRetryableProviderError(
                    f"Antigravity authentication failed: {message}",
                    provider=self.provider_name,
                )
            if _is_antigravity_transient_error(message):
                raise RetryableProviderError(
                    f"Antigravity temporary failure: {message}",
                    provider=self.provider_name,
                )
            _raise_for_http_error(self.provider_name, response, body)

        data = body.get("data") or body
        email = str(data.get("email") or "").strip()
        status = str(data.get("status") or ("matched" if email else "no_match")).strip()
        
        if status == "matched" and email:
            return ProviderLookupResult(
                provider=self.provider_name,
                status=status,
                email=email,
                secondary_email=str(data.get("secondary_email") or ""),
                email_preview=str(data.get("email_preview") or ""),
                contact=str(data.get("contact_number") or ""),
                contact_preview=str(data.get("contact_preview") or ""),
                normalized_profile_link=str(data.get("linkedin_url") or contact.hr_profile_link or ""),
                resolved_name=str(data.get("name") or contact.hr_name or ""),
                resolved_position=str(data.get("position") or contact.hr_position or ""),
                raw_payload=body,
            )
        if status == "preview_match":
            return ProviderLookupResult(
                provider=self.provider_name,
                status=status,
                email_preview=str(data.get("email_preview") or ""),
                contact_preview=str(data.get("contact_preview") or ""),
                normalized_profile_link=str(data.get("linkedin_url") or contact.hr_profile_link or ""),
                resolved_name=str(data.get("name") or contact.hr_name or ""),
                resolved_position=str(data.get("position") or contact.hr_position or ""),
                raw_payload=body,
            )
        if status == "lookup_quota_reached":
            raise QuotaExceededError("Antigravity quota or rate limit blocked lookup.", provider=self.provider_name)
        if status in {"missing_hr_link", "invalid_hr_link"}:
            raise MissingProfileDataError(f"Antigravity could not use recruiter profile input: {status}.", provider=self.provider_name)
        if status in {"profile_only", "no_match"}:
            raise NoEmailFoundError(f"Antigravity returned {status}.", provider=self.provider_name)
        raise NonRetryableProviderError(f"Antigravity returned unsupported status {status!r}.", provider=self.provider_name)


class HunterClient(ProviderClient):
    provider_name = "hunter"

    def __init__(self, api_key: str, base_url: str | None = None, timeout_seconds: int = 30) -> None:
        self.api_key = api_key.strip()
        self.base_url = (base_url or "https://api.hunter.io/v2").rstrip("/")
        self.timeout_seconds = max(1, int(timeout_seconds))
        self.session = requests.Session()

    @property
    def is_usable(self) -> bool:
        return bool(self.api_key)

    def lookup(self, contact: EnrichmentContact, limiter: ProviderRateLimiter) -> ProviderLookupResult:
        if not self.api_key:
            raise MissingProfileDataError("Hunter API key is not configured.", provider=self.provider_name)
        if not contact.company_domain:
            raise MissingProfileDataError("Hunter lookup requires company domain.", provider=self.provider_name)
        if not contact.hr_name or " " not in contact.hr_name.strip():
            raise MissingProfileDataError("Hunter lookup requires recruiter first and last name.", provider=self.provider_name)
        parts = [part for part in contact.hr_name.strip().split() if part]
        first_name = parts[0]
        last_name = parts[-1]
        try:
            response = self.session.get(
                f"{self.base_url}/email-finder",
                params={
                    "api_key": self.api_key,
                    "domain": contact.company_domain,
                    "first_name": first_name,
                    "last_name": last_name,
                },
                timeout=self.timeout_seconds,
            )
        except requests.RequestException as error:
            _capture_provider_exception(self.provider_name, error, contact=contact)
            raise RetryableProviderError(f"Hunter request failed: {error}", provider=self.provider_name) from error
        try:
            payload = response.json()
        except ValueError:
            payload = {"message": response.text}
        if not response.ok:
            _raise_for_http_error(self.provider_name, response, payload)
        data = payload.get("data") or {}
        email = str(data.get("email") or "").strip()
        if not email:
            raise NoEmailFoundError("Hunter did not find a deliverable email.", provider=self.provider_name)
        return ProviderLookupResult(
            provider=self.provider_name,
            status="matched",
            email=email,
            normalized_profile_link=contact.hr_profile_link,
            resolved_name=contact.hr_name,
            resolved_position=contact.hr_position,
            raw_payload=payload,
        )


class ApolloClient(ProviderClient):
    provider_name = "apollo"

    def __init__(self, api_key: str, base_url: str | None = None, timeout_seconds: int = 30) -> None:
        self.api_key = api_key.strip()
        if not self.api_key:
            raise ValueError("Apollo API key missing")
        self.base_url = (base_url or "https://api.apollo.io").rstrip("/")
        self.timeout_seconds = max(1, int(timeout_seconds))
        self.session = requests.Session()
        self._health_checked = False
        self._health_error = ""

    @property
    def is_usable(self) -> bool:
        return bool(self.api_key)

    def _api_root(self) -> str:
        root = self.base_url.rstrip("/")
        for suffix in ("/api/v1", "/v1"):
            if root.endswith(suffix):
                return root[:-len(suffix)]
        return root

    def _health_check_url(self) -> str:
        return f"{self._api_root()}/v1/auth/health"

    def _people_search_url(self) -> str:
        return f"{self._api_root()}/api/v1/mixed_people/api_search"

    def _headers(self) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Cache-Control": "no-cache",
            "Accept": "application/json",
            "X-Api-Key": self.api_key,
        }

    def _ensure_healthy(self, contact: EnrichmentContact) -> None:
        if self._health_checked:
            if self._health_error:
                raise NonRetryableProviderError(self._health_error, provider=self.provider_name)
            return
        try:
            response = self.session.get(
                self._health_check_url(),
                headers=self._headers(),
                timeout=self.timeout_seconds,
            )
        except requests.RequestException as error:
            _capture_provider_exception(
                self.provider_name,
                error,
                contact=contact,
                extra={"apollo_health_check": True},
            )
            self._health_checked = True
            self._health_error = f"Apollo health-check failed: {error}"
            logger.error("Apollo health-check failed, continuing to hunter. reason=%s", error)
            raise NonRetryableProviderError(self._health_error, provider=self.provider_name) from error

        self._health_checked = True
        payload: dict[str, Any]
        try:
            payload = response.json() if response.text else {}
        except ValueError:
            payload = {"message": response.text}
        if response.status_code != 200:
            self._health_error = (
                f"Apollo health-check failed with status {response.status_code}: "
                f"{payload.get('message') or response.text.strip() or 'unknown error'}"
            )
            logger.error("Apollo health-check failed, continuing to hunter. reason=%s", self._health_error)
            raise NonRetryableProviderError(self._health_error, provider=self.provider_name)
        if any(isinstance(value, bool) and value is False for value in payload.values()):
            self._health_error = f"Apollo health-check returned unhealthy response: {payload}"
            logger.error("Apollo health-check failed, continuing to hunter. reason=%s", self._health_error)
            raise NonRetryableProviderError(self._health_error, provider=self.provider_name)

    def lookup(self, contact: EnrichmentContact, limiter: ProviderRateLimiter) -> ProviderLookupResult:
        if not contact.hr_name or not contact.company_name:
            raise MissingProfileDataError(
                "Apollo lookup requires recruiter name and company name.",
                provider=self.provider_name,
            )
        self._ensure_healthy(contact)
        payload = {
            "q_organization_name": contact.company_name,
            "q_keywords": contact.hr_name,
            "page": 1,
            "per_page": 5,
        }
        if contact.hr_profile_link:
            payload["person_linkedin_url"] = contact.hr_profile_link
        try:
            response = self.session.post(
                self._people_search_url(),
                headers=self._headers(),
                json=payload,
                timeout=self.timeout_seconds,
            )
        except requests.RequestException as error:
            _capture_provider_exception(self.provider_name, error, contact=contact)
            raise RetryableProviderError(f"Apollo request failed: {error}", provider=self.provider_name) from error
        try:
            body = response.json()
        except ValueError:
            body = {"message": response.text}
        if not response.ok:
            _raise_for_http_error(self.provider_name, response, body)
        people = body.get("people") or body.get("contacts") or []
        if not people:
            raise NoEmailFoundError("Apollo returned no matching people.", provider=self.provider_name)
        candidate = people[0]
        email = str(candidate.get("email") or candidate.get("email_address") or "").strip()
        if not email:
            raise NoEmailFoundError("Apollo did not return a usable email.", provider=self.provider_name)
        return ProviderLookupResult(
            provider=self.provider_name,
            status="matched",
            email=email,
            normalized_profile_link=str(candidate.get("linkedin_url") or contact.hr_profile_link or ""),
            resolved_name=str(candidate.get("name") or contact.hr_name or ""),
            resolved_position=str(candidate.get("title") or contact.hr_position or ""),
            raw_payload=body if isinstance(body, dict) else {"body": body},
        )
