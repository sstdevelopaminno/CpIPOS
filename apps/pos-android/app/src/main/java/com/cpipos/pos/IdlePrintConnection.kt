package com.cpipos.pos

import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** One idle socket, never shared across keys or concurrently leased.
 * Invalidation fences an outstanding lease from being cached after logout/stop.
 * Only a successful write may retain; an uncertain write is closed by the caller.
 */
internal class IdlePrintConnection<T>(
    private val isOpen: (T) -> Boolean,
    private val close: (T) -> Unit,
    private val idleMs: Long = 45_000L
) {
    internal data class Lease<T>(val generation: Long, val connection: T?)
    private var generation = 0L
    private var idle: T? = null
    private var idleKey: String? = null
    private var expiry: ScheduledFuture<*>? = null
    private val scheduler by lazy {
        ScheduledThreadPoolExecutor(1) { r ->
            Thread(r, "cpipos-bt-idle-expiry").apply { isDaemon = true }
        }.apply {
            removeOnCancelPolicy = true
            setKeepAliveTime(1, TimeUnit.SECONDS)
            allowCoreThreadTimeOut(true)
        }
    }

    @Synchronized
    fun take(key: String): Lease<T> {
        expiry?.cancel(false)
        expiry = null
        val previous = idle
        val matching = previous?.takeIf { idleKey == key && runCatching { isOpen(it) }.getOrDefault(false) }
        idle = null
        idleKey = null
        if (previous != null && matching == null) runCatching { close(previous) }
        return Lease(++generation, matching)
    }

    @Synchronized
    fun retain(key: String, connection: T, lease: Lease<T>): Boolean {
        if (generation != lease.generation || idle != null || !runCatching { isOpen(connection) }.getOrDefault(false)) return false
        idle = connection
        idleKey = key
        try {
            expiry = scheduler.schedule({
                synchronized(this) {
                    if (generation == lease.generation && idle === connection) {
                        idle = null
                        idleKey = null
                        expiry = null
                        generation++
                        runCatching { close(connection) }
                    }
                }
            }, idleMs, TimeUnit.MILLISECONDS)
        } catch (_: RuntimeException) {
            idle = null
            idleKey = null
            expiry = null
            return false
        }
        return true
    }

    @Synchronized
    fun invalidate() {
        generation++
        expiry?.cancel(false)
        expiry = null
        val previous = idle
        idle = null
        idleKey = null
        if (previous != null) runCatching { close(previous) }
    }
}
