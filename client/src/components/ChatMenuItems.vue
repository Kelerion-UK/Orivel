<script setup>
// The entries from lib/chatMenu.js, for any menu about a conversation.
import { ref } from "vue";
import { chatActions } from "../lib/chatMenu.js";
import Icon from "./Icon.vue";

const props = defineProps({ buffer: { type: Object, required: true }, sidebar: Boolean });
const emit = defineEmits(["done"]);
const armed = ref(null); // the action waiting for its second click

function choose(a) {
	if (a.confirm && armed.value !== a.id) {
		armed.value = a.id;
		return;
	}
	a.run(props.buffer);
	emit("done");
}
</script>

<template>
	<div v-for="a in chatActions(buffer, { sidebar })" :key="a.id" class="menu-item" :class="{ danger: a.danger }" :title="a.title ? $t(a.title) : null" @click.stop="choose(a)">
		<Icon :name="a.icon" :size="16" /> {{ armed === a.id ? $t(a.confirm) : $t(a.label) }}
	</div>
</template>
