package com.cpipos.pos

import android.annotation.SuppressLint
import android.app.Presentation
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.view.Display
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

class DualScreenPresentation(
    context: Context,
    display: Display,
    private val customerDisplayUrl: String
) : Presentation(context, display) {
    private var webView: WebView? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val displayWebView = WebView(context).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.databaseEnabled = true
            settings.loadsImagesAutomatically = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.useWideViewPort = true
            settings.loadWithOverviewMode = false
            settings.setSupportZoom(false)
            settings.builtInZoomControls = false
            settings.displayZoomControls = false
            isHorizontalScrollBarEnabled = false
            isVerticalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            settings.userAgentString = buildString {
                append(settings.userAgentString)
                append(" CpIPOS-CustomerDisplay/")
                append(BuildConfig.VERSION_NAME)
                append(" Dual-Screen")
            }

            CookieManager.getInstance().setAcceptCookie(true)
            CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)

            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    return !isAllowedCustomerDisplayUri(request.url)
                }
            }
        }

        webView = displayWebView
        setContentView(displayWebView)
        displayWebView.loadUrl(customerDisplayUrl)
    }

    override fun onStop() {
        CookieManager.getInstance().flush()
        webView?.apply {
            stopLoading()
            loadUrl("about:blank")
            clearHistory()
            removeAllViews()
            destroy()
        }
        webView = null
        super.onStop()
    }

    private fun isAllowedCustomerDisplayUri(uri: Uri): Boolean {
        val target = Uri.parse(customerDisplayUrl)
        return uri.scheme.equals(target.scheme, ignoreCase = true) &&
            uri.host.equals(target.host, ignoreCase = true) && uri.port == target.port &&
            uri.path == target.path && uri.userInfo == null
    }
}
