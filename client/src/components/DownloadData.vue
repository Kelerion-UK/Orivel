<script setup>
// Settings → Account: everything this account has here, as one zip you can browse (server/userzip.js).
</script>

<template>
	<div class="my-uploads">
		<h3>{{ $t("Download your data") }}</h3>
		<p class="hint" style="margin: 0 0 0.6em">{{ $t("A zip with your conversations, one readable text file each, grouped by network, plus the files you uploaded and files from your conversations that are still on this server. It leaves out passwords and sign-in details. A large history takes a while to start.") }}</p>
		<a class="btn sm" href="/api/export-data" download>{{ $t("Download as zip") }}</a>
	</div>
</template>
