package com.cpipos.pos

import java.security.MessageDigest

/** Narrow, pure cookie filter. Do not expose or log the raw header or fingerprint. */
internal object PrintBootstrapSession {
    private val posCookieNames = listOf("pos_session_id", "pos_session_handoff")

    fun posCookies(header: String?): String? {
        if (header.isNullOrBlank() || header.any { it == '\r' || it == '\n' }) return null
        val parts = header.split(';').mapNotNull { raw ->
            val separator = raw.indexOf('=')
            if (separator < 1) return@mapNotNull null
            val name = raw.substring(0, separator).trim()
            val value = raw.substring(separator + 1).trim()
            if (name !in posCookieNames || value.isBlank()) null else name to value
        }
        // Ambiguous duplicate cookie names are rejected rather than selecting an
        // arbitrary credential. Stable ordering avoids redundant re-registration.
        if (parts.groupingBy { it.first }.eachCount().values.any { it > 1 }) return null
        val ordered = parts.sortedBy { it.first }
        return ordered.takeIf { it.isNotEmpty() }?.joinToString("; ") { "${it.first}=${it.second}" }
    }

    fun fingerprint(cookie: String): String =
        MessageDigest.getInstance("SHA-256").digest(cookie.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
}
